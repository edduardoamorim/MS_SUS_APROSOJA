# Auditoria Técnica de Migração: Supabase Cloud → Railway

**Projeto:** MS Sustentável (APROSOJA/MS)  
**Escopo:** Migração integral do backend do **Supabase Cloud** para o **Railway** (**PostgreSQL 17 + PostGIS + API própria Node.js/TypeScript + Railway Storage Buckets**), mantendo o frontend React/PWA hospedado na **Vercel**.  
**Base da Auditoria:** Introspecção ao vivo do Supabase Cloud (schema, políticas RLS, triggers, funções, Storage e Auth) cruzada com análise completa de `frontend/`, `supabase/`, `scripts/`, `tests/` e configurações de build/deploy.

---

## Arquitetura Alvo (Vercel + Railway)

```mermaid
flowchart LR
    User["Usuário (Desktop / PWA Mobile)"] -->|"HTTPS (SPA)"| Vercel["Vercel\n(React 19 + Vite + Workbox + Dexie)"]
    Vercel -->|"HTTPS REST + JWT Bearer\n(/api/*)"| RailwayAPI["Railway App\n(API Node.js / TypeScript)"]

    subgraph Railway["Infraestrutura Railway"]
        RailwayAPI -->|"pg / Pool SQL\n(GeoJSON ↔ PostGIS)"| RailwayPG[("Railway PostgreSQL 17\n+ PostGIS 3.3+ + pg_trgm")]
        RailwayAPI -->|"S3 SDK (@aws-sdk/client-s3)\nPresigned URLs / Proxy"| RailwayBucket["Railway Storage Buckets\n(S3-Compatible Privado)"]
        RailwayAPI -->|"API HTTP\n(Chave protegida no servidor)"| Gemini["Google Gemini AI\n(gemini-2.5-flash)"]
        RailwayAPI -->|"SMTP / API Transacional\n(Resend / Postmark / SES)"| Mailer["Serviço de E-mail\n(Convites, Reset, Prospectos)"]
    end
```

---

## 1. Banco de Dados e PostGIS

### 1.1. Volumetria e Inventário Real (Supabase Cloud — PostgreSQL 17)

Tamanho total atual do banco: **473 MB** (majoritariamente ocupado pelas bases geoespaciais CAR e SIGEF de Mato Grosso do Sul).

| Tabela (`public`) | Registros Reais | Tamanho Total (Dados) | Colunas | Tipo PK | Coluna Geoespacial | Observações Críticas |
|---|---:|---:|---:|---|---|---|
| `imoveis_car` | **84.922** | **316 MB** (207 MB) | 33 | `int4` (serial) | `geom` (`GEOMETRY`, SRID `4326`, 2D) | Base fundiária CAR-MS; buscas por `codigosica`, `cod_imovel`, `nomeprop_1`, `nome_imovel`, `numerocar`. |
| `imoveis_sigef` | **84.298** | **111 MB** (82 MB) | 16 | `int4` (serial) | `geom` (`GEOMETRY`, SRID `4326`, 2D) | Base parcelar INCRA/SIGEF; buscas por `parcela_co`, `codigo_imo`, `nome_area`. |
| `respostas_auditoria` | **498** | **21 MB** (120 kB) | 9 | `uuid` | — | ~20,8 MB em TOAST (histórico/Base64). Coluna de texto é **`observacoes`** (plural). |
| `pendencias` | **164** | **4.040 kB** (184 kB) | 13 | `uuid` | — | Possui `evidencia_url` (inclui 2 Base64 hoje), `prazo` (`date`), `motivo_rejeicao`. |
| `perguntas_rtrs` | **115** | **256 kB** | 10 | `uuid` | — | Catálogo oficial dos 115 critérios RTRS (`ativo DEFAULT true`, `ordem DEFAULT 0`). |
| `propriedades` | **12** | **248 kB** | 14 | `uuid` | `geom` (`GEOMETRY`, SRID `4326`, 2D) | 7 de 12 estão com `produtor_id = NULL` hoje. |
| `perfis` | **9** | **64 kB** | 13 | `uuid` | — | Espelho RBAC (`role`: `gestor`/`tecnico`/`produtor`; `status`: `Ativo`/`Inativo`; campos de onboarding). |
| `auditorias` | **12** | **56 kB** | 8 | `uuid` | — | Não possui `data_realizacao`; usa `data_agendamento` e `updated_at`. |
| `documentos_propriedade` | **0** | **16 kB** | 8 | `uuid` | — | Tabela para documentos gerais (`CAR`, `LAU`, `EPI`, `Contrato`, `Outros`). |
| `spatial_ref_sys` | ~8.500 | Sistema PostGIS | 5 | `int4` | — | Tabela interna do PostGIS (não copiar dados, gerada pela extensão). |

### 1.2. Detalhamento de Colunas por Tabela de Domínio

- **`perfis`**: `id` (`uuid PK`), `nome` (`varchar NOT NULL`), `email` (`varchar NOT NULL`), `role` (`varchar NOT NULL DEFAULT 'produtor'`), `regiao` (`varchar`), `fazendas_vinculadas` (`int4 DEFAULT 0`), `status` (`varchar DEFAULT 'Ativo'`), `created_at` (`timestamptz`), `updated_at` (`timestamptz`), `telefone` (`varchar`), `onboarding_concluido` (`bool DEFAULT false`), `onboarding_respostas` (`jsonb`), `onboarding_alertas` (`jsonb`).
- **`propriedades`**: `id` (`uuid PK`), `produtor_id` (`uuid`), `nome_fazenda` (`varchar NOT NULL`), `nome_produtor` (`varchar NOT NULL`), `codigo_car` (`varchar`), `codigo_sigef` (`varchar`), `origem_cadastro` (`varchar DEFAULT 'CAR'`), `municipio` (`varchar DEFAULT 'Geral, MS'`), `geom` (`geometry`), `created_at` (`timestamptz`), `updated_at` (`timestamptz`), `etapa` (`varchar DEFAULT 'Prospecção'`), `area_soja_ha` (`numeric`), `tecnico_id` (`uuid`).
- **`auditorias`**: `id` (`uuid PK`), `propriedade_id` (`uuid`), `tecnico_responsavel_id` (`uuid`), `data_agendamento` (`timestamptz`), `status` (`varchar DEFAULT 'Autoavaliação'`), `created_at` (`timestamptz`), `updated_at` (`timestamptz`), `etapa` (`varchar DEFAULT 'Prospecção'`).
- **`perguntas_rtrs`**: `id` (`uuid PK`), `secao` (`varchar NOT NULL`), `numero_criterio` (`varchar NOT NULL`), `enunciado` (`text NOT NULL`), `created_at` (`timestamptz`), `ponderacao` (`varchar`), `orientacao` (`text`), `criterio` (`text`), `ativo` (`bool DEFAULT true`), `ordem` (`int4 DEFAULT 0`). *(Nota: a coluna `interpretacao_nacional` da migration local `048` não está presente no Cloud hoje; o frontend extrai esse bloco de `orientacao` via `parseOrientacoes()`.)*
- **`respostas_auditoria`**: `id` (`uuid PK`), `auditoria_id` (`uuid`), `pergunta_id` (`uuid`), `conforme` (`bool NOT NULL DEFAULT false`), `observacoes` (`text`), `evidencia_url` (`text`), `created_at` (`timestamptz`), `updated_at` (`timestamptz`), `nao_se_aplica` (`bool DEFAULT false`).
- **`pendencias`**: `id` (`uuid PK`), `propriedade_id` (`uuid NOT NULL`), `titulo` (`varchar NOT NULL`), `descricao` (`text NOT NULL`), `status` (`varchar DEFAULT 'Pendente'`), `prazo` (`date`), `evidencia_url` (`text`), `resolucao_descricao` (`text`), `motivo_rejeicao` (`text`), `criado_por` (`uuid`), `created_at` (`timestamptz`), `updated_at` (`timestamptz`), `tecnico_responsavel_id` (`uuid`).
- **`documentos_propriedade`**: `id` (`uuid PK`), `propriedade_id` (`uuid`), `nome` (`varchar NOT NULL`), `categoria` (`varchar NOT NULL DEFAULT 'Outros'`), `arquivo_url` (`text NOT NULL`), `created_at` (`timestamptz`), `updated_at` (`timestamptz`), `criado_por` (`uuid`).

### 1.3. Constraints, Chaves Estrangeiras (`ON DELETE`) e Índices

- **Constraints `UNIQUE` ativas:**
  - `pendencias_propriedade_id_titulo_key`: `UNIQUE (propriedade_id, titulo)`
  - `perguntas_rtrs_numero_criterio_key`: `UNIQUE (numero_criterio)`
  - `respostas_auditoria_auditoria_id_pergunta_id_key`: `UNIQUE (auditoria_id, pergunta_id)` *(usada em todos os `upsert` de respostas)*
- **Foreign Keys e regras `ON DELETE`:**
  - `auditorias.propriedade_id` → `propriedades(id)` (`ON DELETE CASCADE`)
  - `auditorias.tecnico_responsavel_id` → `perfis(id)` (`ON DELETE SET NULL`)
  - `documentos_propriedade.propriedade_id` → `propriedades(id)` (`ON DELETE CASCADE`)
  - `documentos_propriedade.criado_por` → `perfis(id)` (**`NO ACTION`** — trava exclusão de usuário com documentos)
  - `pendencias.propriedade_id` → `propriedades(id)` (`ON DELETE CASCADE`)
  - `pendencias.criado_por` → `perfis(id)` (`ON DELETE SET NULL`)
  - `pendencias.tecnico_responsavel_id` → `perfis(id)` (**`NO ACTION`** — trava exclusão de técnico com pendências)
  - `propriedades.produtor_id` → `perfis(id)` (`ON DELETE SET NULL`)
  - `respostas_auditoria.auditoria_id` → `auditorias(id)` (`ON DELETE CASCADE`)
  - `respostas_auditoria.pergunta_id` → `perguntas_rtrs(id)` (`ON DELETE RESTRICT`)
- **Índices ativos (20 no total):**
  - 9 PKs (`*_pkey`) + 3 índices únicos das constraints acima.
  - `imoveis_car`: 6 B-Tree (`cod_imovel`, `codigo_imo`, `codigosica`, `municipio`, `numerocar`, `parcela_co`) + 1 GiST (`idx_imoveis_car_geom`).
  - `imoveis_sigef`: 2 B-Tree (`codigo_imo`, `parcela_co`) + 1 GiST (`idx_imoveis_sigef_geom`).
  - **Recomendações para o Railway:** adicionar índice GiST em `propriedades(geom)`, índices B-Tree em FKs (`propriedades(produtor_id)`, `auditorias(propriedade_id)`, `pendencias(propriedade_id)`, `respostas_auditoria(auditoria_id)`) e índices GIN `pg_trgm` em `imoveis_car` / `imoveis_sigef` para acelerar buscas `ILIKE '%termo%'`.

### 1.4. Extensões, Views, Triggers e RPCs

- **Extensões no Cloud:** `postgis 3.3.7` (`public`), `pgcrypto 1.3` (`extensions`), `uuid-ossp 1.1` (`extensions`), `pg_stat_statements 1.11` (`extensions`), `supabase_vault 0.3.1` (`vault` — **não migrar**). Nas migrations locais há também `pg_trgm` (`031`).
- **Views:** Nenhuma view de domínio (apenas `geometry_columns` e `geography_columns` do PostGIS).
- **Triggers ativos no Cloud (2):**
  1. `protect_perfis_sensitive_fields` (`BEFORE INSERT OR UPDATE ON public.perfis` → `trg_protect_perfis_sensitive_fields()`): impede não-gestores de alterarem `role` ou `status`.
  2. `protect_propriedades_privileged_fields` (`BEFORE UPDATE ON public.propriedades` → `trg_protect_propriedades_privileged_fields()`): impede `produtor` de alterar `etapa`, `tecnico_id` e `produtor_id`.
  - *Atenção:* Ambos consultam `auth.uid()` e `get_my_role()`. Na API Node/TS, **substituir por validação explícita de DTO/permissão no service** antes do `INSERT`/`UPDATE`.
- **Triggers presentes apenas nas migrations locais (não ativos no Cloud):**
  - `on_auth_user_created` (`009`), `trg_auto_fetch_property_geom` (`027`/`028`), `trigger_check_propriedade_pendencias` (`019` — recomendável reimplementar na camada de domínio da API ao homologar status `'Certificada'`).
- **Funções/RPCs customizadas no Cloud (10):**
  - **Usadas no Frontend (3):**
    1. `reconciliar_perfil_produtor`: cria/atualiza usuário diretamente em `auth.users`, `auth.identities` e `public.perfis` (usando `extensions.crypt('Senha@123', ...)`), mescla duplicatas e **vincula propriedades com `produtor_id IS NULL` por igualdade textual de `nome_produtor`** (risco de sequestro de fazenda por homônimo). Precisa ser **reescrita como serviço puro na API Node/TS**, desacoplada de `auth.*` e sem senha padrão fixa.
    2. `cadastrar_prospeccao_completa`: transação que cria/vincula produtor, insere N propriedades (`ST_SetSRID(ST_GeomFromGeoJSON(...), 4326)`), cria auditorias e recalcula `fazendas_vinculadas`. Migrar para endpoint transacional `POST /api/prospeccoes`.
    3. `check_recovery_eligibility(p_email)`: verifica se e-mail existe e se perfil não está `Inativo`. Migrar para uso interno da rota `POST /api/auth/forgot-password`.
  - **Infraestrutura RLS/Supabase (5 — descartar na API própria):** `get_my_role`, `is_active_user`, `rls_auto_enable`, `trg_protect_perfis_sensitive_fields`, `trg_protect_propriedades_privileged_fields`.
  - **Legadas não chamadas no Frontend (2):** `check_email_exists` e `cleanup_duplicate_perfis` (UUIDs fixos — descartar).

### 1.5. Divergência entre Migrations Locais (`001`–`049`) e Banco Cloud

O diretório `supabase/migrations/` tem **51 arquivos**, mas várias tabelas locais **não existem no Cloud**:
- `municipios_ms` (`004`) — chamada por `CityInput.tsx` (que hoje cai silenciosamente no fallback em memória).
- `documentos` (`013`) — substituída por `documentos_propriedade` (`044`), mas ainda referenciada na Edge Function `upload-to-gdrive`.
- `prospectos`, `producao_credito`, `grupos_propriedades`, `propriedades_grupos`, `modelos_documentos`, `aceite_termos` (`032_etapa1_novas_tabelas_rls.sql`) — **`LandingPage.tsx` tenta inserir em `prospectos`**, falhando silenciosamente quando a tabela não existe.

### 1.6. Diferença Crítica: PostgREST vs. Driver Node (`pg`) com PostGIS

O PostgREST do Supabase converte automaticamente colunas `geometry` para **GeoJSON** na leitura e aceita GeoJSON no corpo JSON de `INSERT`/`UPDATE`. Um driver Node padrão (`pg`, Prisma, Drizzle) retorna **EWKB hex**.  
Na API Railway, toda leitura de `geom` deve aplicar `ST_AsGeoJSON(geom)::jsonb AS geom` e toda escrita deve usar `ST_SetSRID(ST_GeomFromGeoJSON($n), 4326)` (validando `ST_MakeValid` se necessário e normalizando `MultiPolygon` quando esperado).

---

## 2. Auth e Permissões (RLS)

### 2.1. Estado Atual no Supabase Auth (`auth.users`)

- **Contas existentes:** **12** usuários em `auth.users` contra **9** registros em `public.perfis` (**3 contas órfãs** sem perfil correspondente em `public.perfis`).
- **Provedor único:** `email` (0 OAuth externo, 0 MFA ativo).
- **Formato de senha:** hashes `bcrypt` padrão na coluna `encrypted_password` de `auth.users`. É possível exportar usuários + hashes via dump administrativo para migrar para uma tabela própria `auth_credentials` no Railway (mantendo login transparente sem obrigar todos os usuários a redefinirem senha na virada).

### 2.2. Fluxos de Autenticação no Frontend

| Fluxo | Arquivos | Chamadas Atuais | Como Migrar para API Railway |
|---|---|---|---|
| **Login** | `Login.tsx`, `AuthContext.tsx` | `signInWithPassword()` + `perfis(select)` + `reconciliar_perfil_produtor` | `POST /api/auth/login` → valida `bcrypt` e `perfis.status !== 'Inativo'`, emite `accessToken` (JWT curto) + `refreshToken`. |
| **Sessão / RBAC** | `AuthContext.tsx`, `ProtectedRoute.tsx`, `BaseLayout.tsx` | `getSession()`, `onAuthStateChange()`, `perfis(select)`, cache `ms_cached_role_<uid>` | `GET /api/auth/me` na inicialização + `POST /api/auth/refresh` + interceptor no cliente HTTP. **Corrigir bug atual:** se o perfil não existir em `perfis` (`null`), invalidar sessão imediatamente em vez de usar fallback `user_metadata.role`. |
| **Autocadastro** | `Register.tsx` | `signUp()` (ou `signInWithPassword` se já existir) + `reconciliar` + `propriedades` + `auditorias` | `POST /api/auth/register` em transação única no backend (cria credencial + perfil `produtor` + propriedade opcional + auditoria `Autoavaliação`). |
| **Recuperação de Senha** | `ForgotPassword.tsx`, `ResetPassword.tsx`, `App.tsx` (`PasswordRecoveryRedirector`) | `check_recovery_eligibility` + `resetPasswordForEmail()` + `verifyOtp` / `exchangeCodeForSession` / `setSession` + `updateUser()` | `POST /api/auth/forgot-password` (gera token aleatório SHA-256 em tabela `password_reset_tokens` com expiração e envia e-mail SMTP) → `POST /api/auth/reset-password` (valida token de uso único e atualiza hash). |
| **Troca de Senha Logado** | `ProfileSettings.tsx`, `OnboardingQuestionarioModal.tsx` | `auth.updateUser({ password })` / metadata | `POST /api/auth/change-password` (exigindo senha atual ou sessão autenticada válida). |
| **Criação de Usuário pelo Gestor / Técnico** | `GestorUsuarios.tsx`, `DashboardTecnico.tsx` | `createIsolatedAuthClient().auth.signUp()` + `reconciliar_perfil_produtor` | Substituir `signUp()` isolado no cliente + senha padrão fixa por endpoint administrativo `POST /api/users` / `POST /api/prospeccoes` no backend com envio de convite/link de definição de senha. |
| **Refresh em Background** | `syncEngine.ts`, `SyncStatusBar.tsx` | `auth.getSession()`, `auth.refreshSession()` | Método central `apiClient.refreshSession()` compartilhado pelo SyncEngine e AuthContext. |

### 2.3. Mapeamento Exato das 53 Políticas RLS para Autorização na API

No Supabase Cloud, todas as 9 tabelas têm políticas `PERMISSIVE (ALL = true)` combinadas com **guardas `AS RESTRICTIVE`** (migration `045`), além de 7 políticas em `storage.objects`. Na API Railway, cada endpoint deverá aplicar esta matriz exata via middleware RBAC + escopo de propriedade (`propriedades.produtor_id = req.user.id`):

| Tabela / Recurso | `SELECT` | `INSERT` | `UPDATE` | `DELETE` | Regras / Travas Especiais |
|---|---|---|---|---|---|
| **`perfis`** | `gestor`, `tecnico`: todos.<br>`produtor`/ativo: próprio registro (por `id` ou `email` JWT) **+ leitura de todos onde `role = 'tecnico'`**. | `gestor`, `tecnico`: permitido.<br>`produtor` (onboarding): apenas próprio `id`, `role='produtor'`, `status='Ativo'`. | `gestor`: qualquer.<br>`tecnico`: próprio perfil OU perfis `role='produtor'`.<br>`produtor`: apenas próprio perfil. | Apenas **`gestor`**. | Apenas `gestor` altera `role` e `status`. Usuário `Inativo` tem acesso negado globalmente (`is_active_user()`). |
| **`propriedades`** | `gestor`, `tecnico`: todas.<br>`produtor`: apenas `produtor_id = user.id`. | `gestor`, `tecnico`: qualquer.<br>`produtor`: apenas com `produtor_id = user.id`. | `gestor`, `tecnico`: qualquer.<br>`produtor`: apenas `produtor_id = user.id`. | `gestor`: qualquer.<br>`tecnico`: apenas `tecnico_id = user.id`.<br>`produtor`: **negado**. | `produtor` **não** pode alterar `etapa`, `tecnico_id` nem `produtor_id`. |
| **`auditorias`** | `gestor`, `tecnico`: todas.<br>`produtor`: apenas de suas `propriedades`. | `gestor`, `tecnico`: qualquer.<br>`produtor`: apenas em suas fazendas, com `tecnico_responsavel_id IS NULL` e `status = 'Autoavaliação'`. | `gestor`, `tecnico`: qualquer.<br>`produtor`: apenas próprias fazendas, `tecnico_responsavel_id IS NULL`, `status IN ('Autoavaliação','Concluída')` (mantendo `status='Autoavaliação'` ao gravar). | Apenas **`gestor`**. | Regra da `019` (recomendada na API): bloquear `status = 'Certificada'` se existir pendência não `'Resolvida'`. |
| **`respostas_auditoria`** | `gestor`, `tecnico`: todas.<br>`produtor`: apenas de auditorias das próprias fazendas. | `gestor`, `tecnico`: todas.<br>`produtor`: apenas se auditoria da sua fazenda tiver `tecnico_responsavel_id IS NULL` e `status IN ('Autoavaliação','Concluída')`. | Mesma regra de `INSERT`. | Mesma regra de `INSERT`. | Unique `(auditoria_id, pergunta_id)`. |
| **`pendencias`** | `gestor`, `tecnico`: todas.<br>`produtor`: apenas de suas fazendas. | `gestor`, `tecnico`: todas.<br>`produtor`: apenas próprias fazendas e `status = 'Pendente'`. | `gestor`, `tecnico`: todas.<br>`produtor`: próprias fazendas e `status IN ('Pendente','Em Análise')`. | `gestor`, `tecnico`: permitido.<br>`produtor`: **negado**. | Unique `(propriedade_id, titulo)`. |
| **`documentos_propriedade`** | `gestor`, `tecnico`: todos.<br>`produtor`: apenas de suas fazendas. | Mesma regra de `SELECT`. | Mesma regra de `SELECT`. | Mesma regra de `SELECT`. | No `GestorDocumentos` e `DashboardProdutor`, `podeDeletar` controla remoção pela UI. |
| **`perguntas_rtrs`** | Todos os usuários autenticados ativos (e catálogo PWA). | Apenas **`gestor`**. | Apenas **`gestor`**. | Apenas **`gestor`**. | — |
| **`imoveis_car`** e **`imoveis_sigef`** | **Público** (usado inclusive no `/cadastro` anônimo em `PropertyCodeInput.tsx`). | Apenas **`gestor`**. | Apenas **`gestor`**. | Apenas **`gestor`**. | Proteger endpoint público com paginação e limite de linhas (ex.: max 15 resultados) para evitar scraping massivo. |
| **`storage.objects` (`evidencias`)** | Público no Supabase atual (recomenda-se fechar no Railway via endpoint autenticado). | Usuários ativos (`is_active_user()`). | Usuários ativos (`is_active_user()`). | Usuários ativos (`is_active_user()`). | Na API Railway, validar também vínculo do usuário à `propriedade_id`/`auditoria_id` da chave solicitada. |

---

## 3. Inventário Completo do Supabase no Frontend

A varredura estática em `frontend/src/` identificou **33 arquivos** com dependência direta do SDK `@supabase/supabase-js`:
- **Métodos `auth` usados (12):** `signInWithPassword`, `signOut`, `signUp`, `getSession`, `getUser`, `onAuthStateChange`, `refreshSession`, `resetPasswordForEmail`, `verifyOtp`, `exchangeCodeForSession`, `setSession`, `updateUser`.
- **Alvos em `.from()` (13):** `auditorias`, `propriedades`, `perfis`, `respostas_auditoria`, `pendencias`, `perguntas_rtrs`, `documentos_propriedade`, `imoveis_car`, `imoveis_sigef`, `municipios_ms` *(só local)*, `prospectos` *(só local)*, além de bugs legados onde strings de bucket (`evidencias`, `documentos-e-midias`) passam por `.storage.from()`.
- **RPCs (3):** `reconciliar_perfil_produtor`, `cadastrar_prospeccao_completa`, `check_recovery_eligibility`.
- **Buckets em `.storage.from()` (2):** `evidencias`, `documentos-e-midias`.
- **Edge Functions em `.functions.invoke()` (2):** `send-reset-password`, `send-interest-email`.
- **Realtime (1):** canal `tecnico-dashboard-realtime` em `DashboardTecnico.tsx` (`postgres_changes` em `auditorias` e `respostas_auditoria`).

### 3.1. Inventário Arquivo por Arquivo (`frontend/src/`)

| Arquivo | Auth | `.from()` (Tabelas & Verbos) | RPC / Storage / Functions / Realtime |
|---|---|---|---|
| `lib/supabase.ts` | — | — | Instancia `createClient` + `createIsolatedAuthClient` + extração de `ref` do JWT |
| `App.tsx` | `onAuthStateChange` | — | Redirector de `PASSWORD_RECOVERY` |
| `context/AuthContext.tsx` | `getSession`, `onAuthStateChange`, `signOut` | `perfis(select)` | — |
| `pages/Login.tsx` | `signInWithPassword`, `signOut` | `perfis(select)` | `rpc: reconciliar_perfil_produtor` |
| `pages/auth/Register.tsx` | `signUp`, `signInWithPassword`, `signOut` | `perfis(select,upsert)`, `propriedades(insert,select)`, `auditorias(insert)` | `rpc: reconciliar_perfil_produtor` |
| `pages/auth/ForgotPassword.tsx` | `resetPasswordForEmail` | — | `rpc: check_recovery_eligibility` |
| `pages/auth/ResetPassword.tsx` | `verifyOtp`, `getSession`, `exchangeCodeForSession`, `setSession`, `onAuthStateChange`, `updateUser`, `signOut` | `perfis(select)` | — |
| `pages/profile/ProfileSettings.tsx` | `updateUser` | `perfis(select,update)`, `propriedades(update)` | — |
| `pages/public/LandingPage.tsx` | — | `prospectos(insert)` | `fn: send-interest-email` |
| `pages/gestor/DashboardGestor.tsx` | — | `propriedades(select)`, `auditorias(select,update)`, `pendencias(select,upsert,delete)`, `respostas_auditoria(select)` | — |
| `pages/gestor/GestorUsuarios.tsx` | `signUp` (isolado) | `perfis(select,upsert,update,delete)`, `propriedades(select)`, `auditorias(select)` | `rpc: reconciliar_perfil_produtor`, `fn: send-reset-password` |
| `pages/gestor/GestorPropriedades.tsx` | — | `propriedades(select,insert,update,delete)`, `auditorias(select,insert,update,delete)`, `pendencias(select,update)`, `perfis(select,insert,update)` | `rpc: reconciliar_perfil_produtor` |
| `pages/gestor/GestorAuditorias.tsx` | — | `auditorias(select,insert,update,delete)`, `propriedades(select)`, `perfis(select)`, `pendencias(upsert,delete)` | — |
| `pages/gestor/GestorDocumentos.tsx` | — | `propriedades(select)`, `documentos_propriedade(select,insert,delete)`, `respostas_auditoria(select)`, `pendencias(select)` | `storage: evidencias(upload,getPublicUrl)`, `documentos-e-midias(getPublicUrl)` |
| `pages/gestor/GestorMapa.tsx` | — | `propriedades(select)`, `auditorias(select)`, `perfis(select)`, `imoveis_car(select)`, `imoveis_sigef(select)` | — |
| `pages/gestor/GestorQuestionarios.tsx` | — | `perguntas_rtrs(select,insert,update,delete)` | — |
| `pages/tecnico/DashboardTecnico.tsx` | `signUp` (isolado) | `propriedades(select,insert,update)`, `auditorias(select,insert,update)`, `respostas_auditoria(select,update)`, `pendencias(select)`, `documentos_propriedade(select)`, `perfis(select,upsert,update)`, `imoveis_car(select)`, `imoveis_sigef(select)` | `rpc: cadastrar_prospeccao_completa`, `reconciliar_perfil_produtor`; `realtime: tecnico-dashboard-realtime` |
| `pages/produtor/DashboardProdutor.tsx` | `getUser` | `propriedades(select,insert)`, `auditorias(select,insert)`, `pendencias(select,update)`, `respostas_auditoria(select)`, `documentos_propriedade(select,insert,delete)`, `perfis(select,upsert)`, `imoveis_car(select)`, `imoveis_sigef(select)` | `rpc: reconciliar_perfil_produtor`; `storage: evidencias(upload,getPublicUrl)`, `documentos-e-midias(getPublicUrl)` |
| `components/auditoria/QuestionarioRTRS.tsx` | — | `perguntas_rtrs(select)`, `respostas_auditoria(select,upsert)`, `auditorias(select,insert,update,upsert)`, `propriedades(select,update)`, `pendencias(select,update,upsert)`, `perfis(select,update)` | `storage: evidencias` & `documentos-e-midias` (`upload`, `getPublicUrl`, `list`, `remove`) |
| `components/auditoria/AuditUnifiedInspectionModal.tsx` | — | `auditorias(select)`, `propriedades(select)`, `respostas_auditoria(select)`, `pendencias(select)`, `perfis(select)` | — |
| `components/auditoria/OnboardingQuestionarioModal.tsx` | `getUser`, `updateUser` | `perfis(update)`, `propriedades(select,upsert)`, `pendencias(upsert)` | — |
| `components/pendencias/PendenciasManagerModal.tsx` | `getUser` | `pendencias(select,insert,update,delete)` | — |
| `components/layout/BaseLayout.tsx` | — | `perfis(select)` | — |
| `components/form/PropertyCodeInput.tsx` | — | `imoveis_car(select)`, `imoveis_sigef(select)` | — |
| `components/form/CityInput.tsx` | — | `municipios_ms(select)` | — |
| `components/ui/SyncStatusBar.tsx` | `refreshSession` | — | — |
| `lib/etapaUtils.ts` | — | `propriedades(update)`, `auditorias(update)` | — |
| `lib/evidenceService.ts` | — | `respostas_auditoria(update)` | `storage: evidencias(getPublicUrl,list)` |
| `lib/pendenciaService.ts` | — | `auditorias(select)`, `perguntas_rtrs(select)`, `respostas_auditoria(select,update)` | — |
| `lib/pdf/auditReportData.ts` | — | `auditorias(select)`, `propriedades(select)`, `perfis(select)`, `respostas_auditoria(select)` | — |
| `services/precacheService.ts` | — | `perguntas_rtrs(select)`, `propriedades(select)`, `auditorias(select)`, `respostas_auditoria(select)`, `pendencias(select)` | — |
| `services/syncEngine.ts` | `getSession`, `refreshSession` | `perguntas_rtrs(select)`, `propriedades(select,upsert)`, `auditorias(select,insert,update,upsert)`, `respostas_auditoria(upsert)` | `storage: evidencias` & `documentos-e-midias` (`upload`, `getPublicUrl`, `list`, `remove`) + `pingSupabase()` via `HEAD /rest/v1/` |

> **Padrões PostgREST a substituir na API Node/TS:**
> 1. **Joins aninhados no `.select(...)`**: ex.: `auditorias(..., propriedades(...))` e `respostas_auditoria(..., auditorias(propriedades(...)), perguntas_rtrs(...))`. Os endpoints REST da API devem retornar esses payloads agregados prontos (evitando N+1 queries no cliente).
> 2. **Consultas `ILIKE` sequenciais do CAR/SIGEF**: `PropertyCodeInput.tsx` dispara até 15 queries em loop. Substituir por `GET /api/geo/car/search?q=...` e `GET /api/geo/sigef/search?q=...` usando uma única query indexada.
> 3. **Realtime**: substituir `tecnico-dashboard-realtime` por SSE (`/api/events`), WebSocket ou polling leve ao focar janela.

---

## 4. Modo Offline e PWA

### 4.1. Banco Local Dexie v6 (`MSSustentavelLocalDB` — `frontend/src/lib/offlineDb.ts`)

| Store IndexedDB | Chave / Índices | Função |
|---|---|---|
| `outbox_mutations` | `++id, client_mutation_id, table, status, created_at, next_retry_at, [table+status]` | Fila legada de mutações em tabelas Postgres (`propriedades`, `auditorias`, `respostas_auditoria`). |
| `outbox_files` | `id, client_mutation_id, bucket, status, created_at, next_retry_at` | Fila legada de blobs físicos para upload (2PC: `pending` → `uploaded_pending_db` → removido após commit no DB). |
| `sync_journal` | `++id, auditoria_id, pergunta_id, status, created_at, [auditoria_id+pergunta_id]` | **Unified WAL** (Write-Ahead Log) atômico por resposta/foto, com suporte a `file_blob` e `is_explicit_delete`. |
| `cached_perguntas` | `id, secao, numero_criterio, ordem` | Catálogo dos 115 critérios RTRS para 0ms offline. |
| `cached_auditorias` | `id, etapa, status, updated_at, propriedade_id, tecnico_responsavel_id` | Cache reativo (`useLiveAuditorias`) das auditorias/propriedades. |
| `cached_respostas` | `[auditoria_id+pergunta_id], auditoria_id, pergunta_id, updated_at` | Cache local das respostas de checklist e URLs/blobs de evidências. |
| `cached_pendencias` | `id, propriedade_id, auditoria_id, status` | Cache das pendências por fazenda. |
| `read_cache` | `key, updated_at` | Cache genérico chave-valor (`tecnico_propriedades`, etc.). |
| `app_metadata` | `key` | Metadados como `last_field_prep` (último preparo de Modo Campo). |

### 4.2. Mecânica de Sincronização, IDs e Conflitos

- **Fluxo `syncEngine.ts`:**
  - **Etapa 2A (Fast Batch Upsert):** itens do `sync_journal` sem mídia são enviados em lote via `upsert(..., { onConflict: 'auditoria_id,pergunta_id' })` por `auditoria_id`.
  - **Etapa 2B (Mídia individual):** itens com `file_blob` fazem upload para Storage → `upsert` no Postgres → atualização de `cached_respostas` → remoção do journal.
  - **Backoff e Dead-Letter Queue (DLQ):** retentativas exponenciais (`pending_retry`) e isolamento de erros permanentes (`failed_permanently`) para evitar *Head-of-Line Blocking*.
  - **Remoção segura de evidência:** tombstones `is_explicit_delete: true` + `evidencia_url: null` no `sync_journal` evitam que fotos apagadas offline retornem ao reconectar.
- **Geração de IDs:** UUIDs v4 gerados no cliente (`crypto.randomUUID()`), além de IDs sintéticos (`mock-audit-*`, `v-audit-*`, `temp-*`) reconciliados antes do `upsert`. Na API Railway, os endpoints `PUT`/`POST` de sincronização devem aceitar `id` UUID enviado pelo cliente (idempotência).
- **Resolução de Conflitos:** estratégia *Last Write Wins* via `updated_at` e `ON CONFLICT DO UPDATE`. **Fragilidade existente:** `bulkSaveAuditorias()` usa apenas `bulkPut()` e nunca remove do Dexie registros apagados no servidor; `default_auditorias.json` também re-injeta fazendas antigas no cold start.

### 4.3. Pontos do PWA / Workbox Acoplados ao Supabase

1. **`frontend/vite.config.ts`:**
   - `navigateFallbackDenylist`: hoje `/^\/(rest|auth|storage|realtime)\//` → alterar para `/^\/api\//`.
   - `runtimeCaching`: regra `.*\\.supabase\\.co/rest/v1/(perguntas_rtrs).*` → alterar para a URL da API Railway (ex.: `.*\/api\/perguntas-rtrs.*`).
   - `server.proxy`: redireciona `/auth`, `/rest`, `/storage`, `/realtime` para `http://127.0.0.1:54321` → substituir por proxy `/api` para a API Node local (ex.: `http://127.0.0.1:3001`).
2. **`frontend/src/services/syncEngine.ts` (`pingSupabase()`):** faz `HEAD <supabaseUrl>/rest/v1/` com header `apikey`. Deve passar a chamar `GET <apiUrl>/api/health` (sem depender de `apikey` do Supabase).

---

## 5. Storage e Evidências

### 5.1. Estado Real no Supabase Cloud

- **Buckets existentes:** `evidencias` (`public: true`, **28 objetos / ~7,9 MB**), `documentos-e-midias` (`public: true`, 0 objetos), `auditoria-evidencias` (`public: true`, 0 objetos).
- **Como os caminhos estão gravados hoje no Postgres:**
  - `respostas_auditoria.evidencia_url`: **11 URLs HTTP absolutas** apontando para `https://<project-ref>.supabase.co/storage/v1/object/public/evidencias/...` e **1 Base64 Data URL** (`data:image/jpeg;base64,...`).
  - `pendencias.evidencia_url`: **1 URL HTTP absoluta** (Supabase Storage) e **2 Base64 Data URLs**.
  - `documentos_propriedade.arquivo_url`: **0 registros**.
- **Padrões de nomenclatura usados pelo frontend:**
  - Evidência de critério: `evidencia_<auditoriaId>_<perguntaId>_<timestamp>.<ext>` *(regex usada para auto-reconciliação em `DashboardTecnico.tsx`, `syncEngine.ts` e `evidenceService.ts`)*.
  - Documento geral: `doc_gestor_<propriedadeId>_<timestamp>.<ext>` e `doc_produtor_<propriedadeId>_<timestamp>.<ext>`.

### 5.2. Consumo nos Fluxos de Upload, Preview e Geração de PDF

- **Upload:** `QuestionarioRTRS.tsx`, `syncEngine.ts`, `GestorDocumentos.tsx` e `DashboardProdutor.tsx` tentam enviar para `evidencias`, caem para `documentos-e-midias` em erro e, no questionário/pendências, recorrem a **Base64** no Postgres se o Storage falhar.
- **Preview (`EvidencePreviewModal.tsx` + `evidenceService.ts`):**
  - Sanitiza URLs corrompidas (`blob:` concatenado após prefixo HTTP), aceita `data:`, `blob:` e `http(s):`.
  - Se o link estiver quebrado, `resolveEvidenceUrlAsync()` consulta `sync_journal`/`outbox_files` e depois `supabase.storage.from('evidencias').list('', { search: prefix })` para recuperar o arquivo.
  - Exibe imagens em `<img>` e PDFs em `<iframe>` (portanto, o endpoint de leitura no Railway deve devolver `Content-Type` real e `Content-Disposition: inline`).
- **Geração de PDF (`frontend/src/lib/pdf/imageLoader.ts`):**
  - Baixa cada imagem via `fetch(url, { mode: 'cors' })`, desenha em `<canvas>` com `img.crossOrigin = 'anonymous'`, redimensiona (max 800×800 JPEG) e injeta no `jsPDF`.
  - **Ponto crítico para Railway Storage Buckets:** Se o bucket S3-compatible não tiver política **CORS** liberando `GET` para a origem da Vercel (ou se o download não passar por um endpoint proxy da API com header `Access-Control-Allow-Origin`), **o `fetch` falha e o PDF é gerado sem as fotos**.

### 5.3. Arquitetura Recomendada no Railway Storage Buckets

1. Utilizar **1 bucket privado** no Railway (API S3-compatible via `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`), organizando por prefixos (`evidencias/`, `documentos/`, `pendencias/`).
2. Gravar no banco **chaves relativas limpas** (ex.: `evidencias/<auditoriaId>/<perguntaId>_<ts>.jpg`) ou URL da própria API (`/api/files/evidencias/...`), evitando acoplar o banco ao hostname do bucket.
3. Servir leitura via **Presigned GET URL** (com CORS configurado no bucket para a Vercel) ou via **proxy autenticado na API** (`/api/files/*`) validando token JWT e acesso à fazenda — resolvendo de uma vez privacidade, LGPD e CORS no `jsPDF`.
4. Na virada: baixar os **28 objetos** do bucket `evidencias`, converter os **3 Base64** de `respostas_auditoria`/`pendencias` para arquivos reais no bucket Railway e atualizar as 12 URLs legadas no Postgres.

---

## 6. Edge Functions, E-mails e Integrações

### 6.1. Edge Functions (`supabase/functions/`)

| Edge Function | Status no Cloud | Chamada no Frontend | Destino na API Railway |
|---|---|---|---|
| `send-reset-password` | **ACTIVE (v1)** | `GestorUsuarios.tsx` | `POST /api/admin/users/:id/reset-link` — valida JWT + `role='gestor'` + ativo, gera token de uso único no Postgres e devolve link `/redefinir-senha?token=...`. |
| `invite-user` | Apenas local | Não invocada hoje | `POST /api/admin/users/invite` — proteger com autenticação de `gestor` *(a função local atual não verifica JWT!)* + envio de e-mail transacional. |
| `send-interest-email` | Apenas local | `LandingPage.tsx` | `POST /api/public/prospectos` — gravar na tabela `prospectos` e disparar e-mail real para `analistatecnico@aprosojams.org.br` *(hoje a função só faz `console.log`)*. |
| `upload-to-gdrive` | Apenas local | Não invocada | **Descontinuar** (legado: referencia tabela inexistente `documentos` e Google Drive Service Account). |

### 6.2. E-mails Transacionais e Templates

- O Supabase Auth enviava e-mails automaticamente para convites e recuperação (`supabase/templates/invite.html` e `recovery.html`).
- No Railway, **não há servidor de e-mail embutido**: será necessário configurar um provedor SMTP/API (ex.: **Resend**, **Postmark** ou **Amazon SES**) na API Node.js usando os HTMLs já prontos de `supabase/templates/` (ajustando apenas a URL da logo que hoje aponta para `raw.githubusercontent.com/...` para o domínio final da Vercel).

### 6.3. Gemini AI e Demais Integrações Externas

- **Google Gemini (`frontend/src/services/aiService.ts`):** usa `@google/generative-ai` (`gemini-2.5-flash`) diretamente no navegador com `VITE_GEMINI_API_KEY` exposta no bundle. **Migração obrigatória de segurança:** mover `@google/generative-ai` para a API Railway (`POST /api/ai/gestor-briefing` e `POST /api/ai/corrective-actions` autenticados) e remover `VITE_GEMINI_API_KEY` da Vercel.
- **Mapas (`MapView.tsx` e `LocationFinderModal.tsx`):** `maplibre-gl` v5 + `react-map-gl` v8 consumindo tiles raster do **CARTO Voyager** (`a-d.basemaps.cartocdn.com` + `CARTO_BASEMAPS_KEY`) e **Google Maps Hybrid** (`mt0-3.google.com/vt/lyrs=y`). Continuam idênticos no frontend.
- **Outras referências externas:** links `https://wa.me/55...` (WhatsApp), Google Fonts (cacheadas pelo Workbox), 2 imagens fallback do Unsplash em `AuditUnifiedInspectionModal.tsx` e link `https://responsiblesoy.org/`.

### 6.4. Mapeamento de Variáveis de Ambiente (Antes → Depois)

| Ambiente | Antes (Supabase + Vercel) | Depois (Railway + Vercel) |
|---|---|---|
| **Vercel (Frontend)** | `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_GEMINI_API_KEY`, `VITE_CARTO_BASEMAPS_KEY` / `CARTO_BASEMAPS_KEY`, `VITE_BASE_URL` | `VITE_API_URL` (URL da API Railway), `VITE_CARTO_BASEMAPS_KEY` / `CARTO_BASEMAPS_KEY`, `VITE_BASE_URL` |
| **Railway (API Node/TS)** | *(Secrets do Edge Runtime)* `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | `DATABASE_URL` (Postgres+PostGIS), `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `CORS_ORIGIN` (domínio Vercel), `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_REGION`, `GEMINI_API_KEY`, `SMTP_*` / `RESEND_API_KEY`, `APP_PUBLIC_URL` |

---

## 7. Dependências Ocultas, Riscos e Checklist Pré-Migração

### 7.1. Acoplamentos Ocultos e Dívidas Técnicas Encontradas

1. **Bootstrap travado em `main.tsx` e `lib/supabase.ts`:** `isSupabaseConfigured` e `DevDiagnosticScreen` assumem URL `.supabase.co` ou `127.0.0.1:54321` e extraem `ref` do JWT `anon`. Precisam ser substituídos por `apiClient.ts` baseado em `VITE_API_URL`.
2. **Hardcodes de Supabase no código de negócio:**
   - `QuestionarioRTRS.tsx` verifica strings literais `'supabase.local'` e `'1787833477963'`.
   - `DashboardTecnico.tsx` possui UUIDs hardcoded de técnicos antigos (`isTechnicianMatch`), mapeamento hardcoded de nomes de fazendas (`chapad`, `campanar`, `rio verde`, etc.), `default_auditorias.json` com dados antigos e o efeito de "Auto-Cura" que sobrescreve `respostas_auditoria.updated_at` ao abrir a aba de Documentação.
3. **Bug silencioso em `auditReportData.ts`:** as linhas 109–110 e 127 selecionam `area_total, area_soja` de `propriedades`, mas a coluna real no banco é **`area_soja_ha`** (em PostgREST retornava erro 400 silencioso em alguns cenários; na API própria usar apenas colunas reais).
4. **Inconsistência de categorias no Portal do Técnico:** `DashboardTecnico.tsx` grava `'CHECKLIST RTRS'` / `'REGULARIZAÇÃO'` em caixa alta, enquanto `DocumentsExplorer.tsx` filtra `'Checklist RTRS'` / `'Regularização'`.
5. **Scripts, testes e CI legados acoplados ao Supabase:**
   - **38 scripts** em `scripts/` (`import_car_sigef*.js`, `migrate_base64_to_storage.cjs`, `seed_*`, `test_migration_*`).
   - `tests/test_db_workflow.py` (usa `supabase-py` e `keys.env`).
   - `2_iniciar_banco.bat` (`npx supabase start`).
   - `.github/workflows/deploy.yml` (deploy automático no GitHub Pages em push na `main`).

### 7.2. Riscos Críticos na Virada e Mitigações

| Risco | Impacto | Mitigação Obrigatória |
|---|---|---|
| **1. Dump/Restore de 473 MB com PostGIS** | Erros ao restaurar objetos internos `auth.*`, `storage.*`, `extensions.*` ou falhas de permissão do `postgres` gerenciado do Railway. | Exportar **apenas o schema `public`** (`pg_dump --schema=public --no-owner --no-privileges`) após criar no Railway as extensões `postgis`, `pgcrypto`, `uuid-ossp` e `pg_trgm` antes do restore; validar contagem de `84.922` CAR + `84.298` SIGEF e `ST_IsValid(geom)`. |
| **2. Migração de Usuários (`auth.users`) e Contas Órfãs** | Usuários perderem acesso na virada ou contas deletadas reaparecerem. | Antes da virada: limpar as **3 contas órfãs** de `auth.users`, revisar as **7 propriedades com `produtor_id = NULL`**, corrigir FKs `NO ACTION` (`documentos_propriedade.criado_por`, `pendencias.tecnico_responsavel_id`) para `SET NULL`, e migrar os hashes `bcrypt` de `auth.users` para `auth_credentials` no Railway (ou disparar redefinição controlada). |
| **3. CORS e Quebra de Imagens no PDF (`jsPDF`)** | Imagens abrem na tela (`<img>`), mas somem silenciosamente ao clicar em "Exportar PDF". | Servir arquivos via proxy autenticado da API Railway (`/api/files/*`) ou configurar CORS explícito do domínio Vercel no Railway Bucket, validando `loadImageAsDataUrl()` em produção antes da virada. |
| **4. Cache PWA / IndexedDB Desalinhado nos Tablets de Campo** | Técnicos com filas offline antigas ou Service Worker antigo continuarem apontando para URLs do Supabase. | Antes do cutover: solicitar sincronização completa (`syncNow`) de todos os aparelhos em campo; no deploy da nova versão, incrementar versão do `MSSustentavelLocalDB` (Dexie v7) limpando `cached_*` obsoleto e URLs antigas de `supabase.co`. |
| **5. Segurança de Senha Padrão e Endpoints Públicos** | Criação de usuários com senha fixa (`Senha@123`) e busca pública CAR/SIGEF sem limite. | Remover senha padrão fixa (usar convite/reset por token), aplicar rate-limit (`express-rate-limit` / `@fastify/rate-limit`) em `/api/auth/*`, `/api/public/prospectos` e `/api/geo/*/search`, e restringir `CORS_ORIGIN` na API Railway. |

### 7.3. Sequência Recomendada de Execução (Roadmap)

1. **Saneamento Pré-Migração:** limpar contas órfãs, ajustar FKs `NO ACTION` para `SET NULL`, remover os 3 Base64 do Postgres subindo para Storage, e corrigir bugs de `auditReportData.ts` (`area_soja_ha`) / `DashboardTecnico.tsx`.
2. **Provisionamento Railway:** criar PostgreSQL 17 + PostGIS, Storage Bucket privado e serviço Node/TypeScript; restaurar apenas `public` (schema + dados) + importar credenciais `bcrypt` de `auth.users` + migrar os 28 objetos do bucket `evidencias`.
3. **Construção da API Node/TypeScript:** implementar Auth JWT + Refresh + Reset/Convite SMTP, camada RBAC espelhando todas as regras da Seção 2.3, endpoints REST com GeoJSON (`ST_AsGeoJSON`/`ST_GeomFromGeoJSON`), proxy/signed URLs de Storage, endpoint `/api/ai/*` (Gemini) e `GET /api/health`.
4. **Adaptação do Frontend (`frontend/`):** trocar `lib/supabase.ts` por `apiClient.ts` nos 33 arquivos, adaptar `syncEngine.ts`, `offlineDb.ts` (v7), `vite.config.ts` (Workbox + proxy dev) e variáveis na Vercel.
5. **Homologação Paralela & Cutover:** testar em Preview URL da Vercel apontando para Railway (login dos 3 perfis, CAR/SIGEF, offline + sync 2PC, upload/preview e **Exportar PDF** com fotos) antes de apontar a produção (`main`).

---

## 8. Atualizações Pós-Auditoria (Dezembro/2026)

Alterações aplicadas em produção após a auditoria inicial que também devem ser replicadas na migração para Railway:
- **Migrations `050` e `051` (`public.respostas_auditoria`):** adicionadas colunas `evidencia_uploaded_at (timestamptz)` e `evidencias (jsonb NOT NULL DEFAULT '[]')` com triggers bidirecionais mantendo paridade com `evidencia_url` e suportando até **5 anexos por critério** (`evidenceService.ts`).
- **Migration `052` (`pg_trgm` em `imoveis_car` e `imoveis_sigef`):** habilitada extensão `pg_trgm` e criados **8 índices GIN trigram** (`gin_trgm_ops`) para eliminar *Full Table Scans* em buscas `ILIKE`.
- **Supabase Storage (Plano PRO):** `Enable image transformation = ON` e `Global file size limit = 10 MB` (validado no frontend via `MAX_UPLOAD_FILE_SIZE_MB = 10` em `evidenceService.ts` e tratamento explícito de `413` no `syncEngine.ts`).
- **Offline/UX:** adicionada reconciliação atômica segura (`reconcileCachedAuditorias` / `reconcileCachedPendencias`), bootstrap 0ms de sessão no `AuthContext`, cache de GeoJSON/documentos no `read_cache` e unificação documental em `documentsService.ts`.
