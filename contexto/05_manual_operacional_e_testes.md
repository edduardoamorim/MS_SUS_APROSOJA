# 05. Manual Operacional, Migrations, Testes e Histórico de Regressões

Este documento orienta a operação local, a manutenção de migrations SQL e Edge Functions, a rotina de QA/testes e o registro histórico de bugs críticos já corrigidos (guia de *não-regressão*).

---

## 1. Ambiente de Desenvolvimento Local

### Pré-requisitos
- **Node.js `20.x`** (recomendado para paridade com Vercel e GitHub Actions) e `npm`.
- **Git** configurado com acesso ao repositório `edduardoamorim/MS_SUS_APROSOJA`.
- **Docker Desktop** *(opcional)* — necessário apenas se você quiser subir uma instância espelho local do Supabase (`supabase start`). No fluxo padrão conectado ao Supabase Cloud, basta configurar as variáveis de ambiente em `frontend/.env.local`.
- **Python 3.10+** *(opcional)* — necessário apenas para executar a suíte de testes de banco `pytest tests/test_db_workflow.py` ou scripts utilitários de carga/importação.

### Scripts `.bat` na Raiz do Repositório (Windows)
Para agilizar a rotina local no Windows, a raiz do repositório contém 4 scripts auxiliares:

| Script | Função |
|--------|--------|
| `1_instalar_dependencias.bat` | Instala as dependências npm do aplicativo em `frontend/`. |
| `2_iniciar_banco.bat` | Inicializa o stack local do Supabase via Docker (`npx supabase start`). |
| `3_iniciar_site.bat` | Sobe o servidor de desenvolvimento Vite na porta `5173` (`--host`, acessível na rede local/mobile). |
| `4_compactar_projeto.bat` | Gera pacote compactado de backup local. |

### Comandos Essenciais do Frontend (`frontend/`)

Execute a partir da raiz do repositório (usando `--prefix frontend`) ou entrando na pasta `frontend/`:

```powershell
# Instalar dependências
npm.cmd --prefix frontend install

# Rodar servidor de desenvolvimento (http://localhost:5173)
npm.cmd --prefix frontend run dev

# Validação estrita de TypeScript + Build de produção (PWA + Workbox + Vite)
npm.cmd --prefix frontend run build

# Lint com ESLint
npm.cmd --prefix frontend run lint

# Pré-visualizar o bundle compilado (frontend/dist) localmente
npm.cmd --prefix frontend run preview
```

### Proxy Local do Vite e Resolução Dinâmica do Cliente Supabase
- **`frontend/vite.config.ts`**: Em modo `dev` (porta `5173`), os caminhos `/auth`, `/rest`, `/storage` e `/realtime` (com WebSocket) possuem proxy transparente para `http://127.0.0.1:54321` (Supabase local via Docker).
- **`frontend/src/lib/supabase.ts`**:
  1. Lê `VITE_SUPABASE_URL` e `VITE_SUPABASE_ANON_KEY`.
  2. Se a chave existir mas a URL for omitida, decodifica o campo `ref` do payload JWT da chave `anon` e monta automaticamente `https://<ref>.supabase.co`.
  3. Se nenhuma chave for fornecida, cai em fallback para o Supabase local em `http://127.0.0.1:54321`.
- **Caixa de E-mail Local (Docker):** Ao usar Supabase local, os e-mails de cadastro e recuperação são capturados pelo Inbucket em `http://localhost:54324`.

---

## 2. Catálogo de Migrations SQL (`supabase/migrations/`)

O diretório [`supabase/migrations/`](../supabase/migrations/) contém **56 arquivos SQL** (numerados de `001` a `054`, incluindo pares `045_*` e `047_*`).

### 2.1. Estado Atual: Local vs. Supabase Cloud

> **Atenção Operacional:** O banco do Supabase Cloud foi provisionado inicialmente via scripts de setup direto e, a partir de novembro/2026, passou a registrar migrations formais no catálogo `supabase_migrations`. Por isso existem:
> - **56 arquivos SQL** no repositório local (`001`–`054`).
> - **10 migrations rastreadas formalmente no Cloud** (verificadas via introspecção MCP):
>   1. `20261104204100_add_rtrs_producer_constraints_and_columns`
>   2. `20261104211828_add_tecnico_id_column`
>   3. `20261104211903_fn_cleanup_perfis`
>   4. `20261126203256_enforce_role_rls_restrictive_policies` (espelha `045_enforce_role_rls_policies.sql`)
>   5. `20261126210742_password_recovery_rpc` (espelha `049_password_recovery_rpc.sql`)
>   6. `050_add_evidencia_uploaded_at` (espelha `050_add_evidencia_uploaded_at.sql`)
>   7. `051_add_evidencias_jsonb` (espelha `051_add_evidencias_jsonb.sql`)
>   8. `052_optimize_gis_trgm_indexes` (espelha `052_optimize_gis_trgm_indexes.sql`)
>   9. `053_auto_resolve_propriedades_geom` (espelha `053_auto_resolve_propriedades_geom.sql`)
>   10. `054_smart_resolve_propriedades_geom` (espelha `054_smart_resolve_propriedades_geom.sql`)
> - **Divergência conhecida:** As tabelas planejadas na migration local `032_etapa1_novas_tabelas_rls.sql` (`prospectos`, `producao_credito`, `grupos_propriedades`, `propriedades_grupos`, `modelos_documentos`, `aceite_termos`) **não estão criadas no Supabase Cloud** até o momento.

### 2.2. Marcos Principais das Migrations Locais

| Faixa / Arquivo | Marco Técnico |
|-----------------|---------------|
| `001` – `005` | Schema base RTRS, perfis, PostGIS (`geom`), coluna `ativo` em `perguntas_rtrs`. |
| `006` – `010` | Tabela `pendencias`, estatísticas de municípios, trigger `sync_profiles`, correção de recursão infinita de RLS (`010`). |
| `011` – `015` | Bucket de Storage, autonomia do técnico em campo (`012`/`014`), documentos e vínculo de técnico em pendências. |
| `016` – `019` | Tabelas `imoveis_car` e `imoveis_sigef`, ajuste geométrico, bloqueio de certificação com pendências ativas (`019`). |
| `020` – `026` | Expansão dos 115 indicadores RTRS (`ordem`), RPC `cadastrar_prospeccao_completa` (`023`), `check_email_exists` (`024`), ajustes RLS de perguntas e CAR/SIGEF. |
| `027` – `031` | Auto-fetch de geometria e município via PostGIS, visão colaborativa de técnicos, `motivo_rejeicao` em pendências, expansão das 33 colunas de `imoveis_car`. |
| `032` | *(Apenas local — não aplicada no Cloud)* Novas tabelas futuras de créditos, grupos, modelos e aceite de termos. |
| `033` – `041` | Permissões/grants, resolução em cascata de municípios, correções de RLS em `respostas_auditoria` e isolamento de produtor (`039`), campos de contato padronizados (`040`), reload do schema cache PostgREST (`036`/`041`). |
| `042` – `044` | Coluna `etapa` (`Prospecção`, `Auditoria Prévia`, `Auditoria Oficial`), default `Prospecção`, tabela `documentos_propriedade`. |
| `045` (`enforce_role_rls_policies` & `storage_migration_and_cleanup`) | **Blindagem de produção:** 46 políticas `AS RESTRICTIVE`, helpers `get_my_role()` / `is_active_user()`, triggers de proteção de colunas privilegiadas e organização de Storage. |
| `046` – `047` | Endurecimento do PostGIS (`extensions` schema e revogação de acesso da API a `spatial_ref_sys`). |
| `048` – `049` | Coluna `interpretacao_nacional` em `perguntas_rtrs` e RPC `check_recovery_eligibility` para recuperação de senha. |
| `050` – `051` | Colunas `evidencia_uploaded_at` (`timestamptz`) e `evidencias` (`jsonb`, até 5 anexos/critério) com triggers bidirecionais em `respostas_auditoria`. |
| `052` | Extensão `pg_trgm` e 8 índices GIN trigram em `imoveis_car` e `imoveis_sigef` para eliminar *Full Table Scans* e consumo excessivo de Disk IO. |
| `053` | Trigger `trg_auto_resolve_propriedade_geom` (`BEFORE INSERT OR UPDATE`) + backfill automático de polígonos oficiais CAR/SIGEF em `public.propriedades`. |
| `054` | Evolução da trigger `trg_auto_resolve_propriedade_geom` com normalização alfanumérica + match tolerante a erro de digitação (`pg_trgm`) + backfill de polígonos das propriedades reais. |

### 2.3. Seeds do Repositório
- `supabase/seed.sql`: Dados iniciais básicos para ambiente local.
- `supabase/seed_rtrs.sql`: Carga completa dos **115 critérios oficiais RTRS** (baseada em `base_doc_RTRS/rtrs_questions.json`).

### 2.4. Regra de Ouro para Novas Migrations
- Escreva sempre migrations **estritamente aditivas e idempotentes** (`CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`, `CREATE OR REPLACE FUNCTION`, `CREATE OR REPLACE TRIGGER`, políticas `AS RESTRICTIVE`).
- **Nunca** execute `DROP TABLE`, `TRUNCATE` ou `DELETE` sem backup e aprovação explícita quando estiver atuando no Supabase Cloud.

---

## 3. Catálogo de Edge Functions (`supabase/functions/`)

| Função | Pasta Local | Status no Supabase Cloud | Finalidade |
|--------|-------------|--------------------------|------------|
| `send-reset-password` | `supabase/functions/send-reset-password/` | **ACTIVE (v1)** | Gera `action_link` oficial de recuperação de senha via `auth.admin.generateLink` após validar JWT + perfil `gestor` ativo. |
| `invite-user` | `supabase/functions/invite-user/` | Apenas local | Fluxo administrativo para convite oficial de novos usuários via e-mail. |
| `send-interest-email` | `supabase/functions/send-interest-email/` | Apenas local | Notificação de novos leads/produtores interessados na Landing Page. |
| `upload-to-gdrive` | `supabase/functions/upload-to-gdrive/` | Apenas local | Integração opcional de espelhamento de evidências para Google Drive. |

Para publicar ou atualizar uma Edge Function no Supabase Cloud via CLI:

```powershell
npx supabase functions deploy send-reset-password --no-verify-jwt
```
*(A flag `--no-verify-jwt` é utilizada em `send-reset-password` porque a própria função valida o JWT manualmente no runtime Deno após responder corretamente ao preflight CORS `OPTIONS`.)*

---

## 4. Rotina de Testes e Checklist de QA

### 4.1. Testes Automatizados de Banco (Python / Pytest)
Valida isolamento RLS e fluxos críticos diretamente no PostgreSQL:

```powershell
pip install -r requirements.txt
pytest tests/test_db_workflow.py
```

### 4.2. Build Gate Obrigatório (Antes de Todo Commit/Deploy)
```powershell
npm.cmd --prefix frontend run build
```
O comando executa `tsc -p tsconfig.app.json --noEmit && vite build`. Qualquer commit ou deploy só deve ocorrer com **0 erros de TypeScript** e geração limpa do bundle + Service Worker (`frontend/dist/sw.js`).

### 4.3. Checklist Manual de QA Pós-Build (Os 3 Perfis)
1. **Autenticação & Recuperação:**
   - Login real com conta ativa (`produtor`, `tecnico`, `gestor`) redireciona para o portal correto.
   - Conta com `status = 'Inativo'` é bloqueada no login e na recuperação de senha.
   - `/esqueci-a-senha` e geração de link administrativo em `GestorUsuarios` levam corretamente a `/redefinir-senha`.
2. **Jornada de Vistoria RTRS (Técnico e Produtor):**
   - Abrir uma auditoria e confirmar total exato de **115 critérios ativos** (`5 Princípios`).
   - Marcar `Conforme`, `Não Conforme` e `Não se Aplica`; anexar uma evidência (imagem/PDF) e **remover** a evidência verificando que ela não retorna ao reabrir ou sincronizar.
   - Submeter os 115 critérios e confirmar envio rápido em lote único (sem travamento visual/flicker).
3. **Paridade de Score (Técnico vs. Gestor vs. PDF):**
   - Comparar o score percentual e a matriz de prazos (Imediato 15d / Curto 60d / Médio 120d) na visão do **Técnico**, na **Deliberação do Gestor** (`RevisaoAuditoria`), no **Detalhe da Auditoria** (`AuditDetailModal`) e no **PDF Oficial exportado** — os valores devem ser **100% idênticos**.
4. **Pendências e Documentos Unificados:**
   - Abrir a Central de Documentos (`DocumentsExplorer`) em Gestor, Técnico e Produtor e testar pré-visualização via `EvidencePreviewModal`.
   - Criar pendência (Técnico), anexar comprovação (Produtor → `Em Análise`), aprovar ou rejeitar com motivo (Técnico/Gestor) via `PendenciasManagerModal`.
5. **Modo Offline (PWA):**
   - Em DevTools → Network → *Offline*, responder critérios no `QuestionarioRTRS`, verificar fila local no Dexie/IndexedDB, reconectar e confirmar escoamento automático da fila para o Supabase.

---

## 5. Registro Histórico de Regressões Resolvidas (*Não Retroceder*)

Esta lista documenta defeitos reais já diagnosticados e definitivamente corrigidos. Qualquer manutenção futura deve preservar essas salvaguardas:

| # | Problema Histórico | Causa Raiz | Solução Definitiva Aplicada |
|---|--------------------|------------|-----------------------------|
| 1 | **Erro `500 Infinite Recursion` em RLS** | Políticas de `propriedades` e `auditorias` referenciavam-se mutuamente. | Separação com funções `SECURITY DEFINER` (`010` e `045`). |
| 2 | **Divergência de datas (-1 dia)** | Conversões UTC sem fuso local em `DatePicker`/string ISO. | Normalização de datas preservando fuso local de MS/Brasília. |
| 3 | **Coluna `observacao` retornando `PGRST204` (400)** | Frontend enviava `observacao` (singular), mas o banco usa `observacoes` (plural). | Todos os `select`/`upsert` padronizados estritamente em `observacoes`. |
| 4 | **Barra de progresso marcando 1%–5% com 0 respondidas** | Rascunhos em `localStorage` continham UUIDs órfãos de seeds antigos. | Cálculo filtrado exclusivamente sobre perguntas ativas + limpeza automática de chaves órfãs. |
| 5 | **Evidência removida voltando a aparecer ("evidência zumbi")** | Condição de corrida entre remoção local, rascunho em cache e sincronização assíncrona no IndexedDB/Supabase. | Implementada limpeza coordenada de `evidencia_url: null` no banco, remoção da fila offline pendente e mecanismo de **tombstone** local para impedir reidratação indevida. |
| 6 | **Bug visual (flicker) e lentidão ao submeter 115 critérios** | Submissão disparava até 115 chamadas sequenciais individuais e múltiplas re-renderizações de estado durante o salvamento. | Consolidado para **upsert em lote único** + estado estável de submissão com feedback determinístico, eliminando piscadas e reduzindo o tempo para segundos. |
| 7 | **Divergência de pontuação entre Técnico (58%, 115 itens) e Gestor (57%, 116 itens)** | A visão do Gestor contabilizava critérios inativos/duplicados (116) enquanto o Técnico filtrava apenas ativos (115), além de fórmulas duplicadas em telas diferentes. | Centralização obrigatória em [`frontend/src/lib/rtrsScoreUtils.ts`](../frontend/src/lib/rtrsScoreUtils.ts) filtrando estritamente perguntas ativas (`ativo !== false`) e consumido de forma única por Técnico, Gestor, Produtor e gerador de PDF. |
| 8 | **Interfaces desalinhadas entre perfis (Frentes 1–5)** | Componentes de auditoria, documentos, pendências, preview de mídia e cabeçalhos foram duplicados por perfil ao longo do tempo. | Unificação arquitetural nos módulos compartilhados: `AuditWorkspaceShell`, `AuditUnifiedInspectionModal`, `AuditReadOnlyCriteriosList`, `AuditFichaSummaryView`, `EvidencePreviewModal`, `DocumentsExplorer`, `PendenciasManagerModal` e `PageHeader`. |
| 9 | **Bloqueio indevido de contas de teste ou fallback inseguro** | Divergência entre senhas do Supabase Auth e fallbacks locais `TEST_USERS`. | Remoção definitiva de `TEST_USERS` / `setFallbackSession`, sincronização das contas reais no Supabase Auth e fluxo completo de recuperação de senha (`049` + `send-reset-password`). |
