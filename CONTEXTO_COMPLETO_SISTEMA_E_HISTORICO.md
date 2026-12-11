# DOCUMENTO DE CONTEXTO TÉCNICO E HISTÓRICO DO SISTEMA

**Projeto:** MS Sustentável (APROSOJA/MS)  
**Destinatário:** Equipe Técnica, DevOps e Agentes de IA  
**Última Atualização:** Dezembro de 2026  
**Repositório GitHub:** `edduardoamorim/MS_SUS_APROSOJA` (Branch `main`)  
**Hospedagem Frontend:** Vercel (`Root Directory: frontend`)  
**Backend:** Supabase Cloud (PostgreSQL 17 + PostGIS + Auth + Storage + Edge Functions)

> Para o dossiê modular completo, consulte a pasta [`contexto/`](./contexto/) (guias `01` a `06`) indexada no [`README.md`](./README.md).

---

## 1. VISÃO GERAL E PERFIS DO SISTEMA

O **MS Sustentável** é a plataforma web/PWA da **APROSOJA/MS** para gestão de conformidade socioambiental, georreferenciamento fundiário (CAR/SIGEF) e preparação de fazendas de Mato Grosso do Sul para a **Certificação RTRS (Round Table on Responsible Soy)** nas três etapas do programa: **1. Prospecção**, **2. Auditoria Prévia** e **3. Auditoria Oficial / Certificação**.

### Perfis Operacionais (RBAC real via `public.perfis` + RLS `RESTRICTIVE`)
1. **Gestor (`gestor`)**: Painel executivo com 7 módulos (`Visão Geral`, `Usuários`, `Propriedades`, `Auditorias`, `Mapa Interativo`, `Documentos`, `Questionários RTRS`), deliberação executiva de vistorias, homologação de certificação e geração de links administrativos de redefinição de senha.
2. **Técnico de Campo (`tecnico`)**: Portal de campo com prospecção rápida de fazendas, vistoria dos **115 critérios RTRS** com suporte **Offline-First (PWA + Dexie/IndexedDB)**, anexação/remoção segura de evidências, gestão de pendências, mapa georreferenciado e emissão de PDF oficial.
3. **Produtor Rural (`produtor`)**: Portal com onboarding guiado, autoavaliação RTRS, acompanhamento do score de conformidade, resolução de pendências com envio de comprovantes e acesso à central documental da propriedade.

---

## 2. ARQUITETURA ATUAL DO FRONTEND (`frontend/`)

- **Stack:** React 19.2, TypeScript 6.0, Vite 8, Tailwind CSS v4, React Router DOM v7, MapLibre GL 5 + `react-map-gl` 8, Dexie v4 (IndexedDB), `vite-plugin-pwa` (Workbox), jsPDF + jspdf-autotable, Lucide React e Google Gemini.
- **Arquitetura Unificada (Frentes 1–5 + Hardening Offline/UX concluídos):**
  - **Bootstrap & Sessão (0ms):** [`AuthContext.tsx`](frontend/src/context/AuthContext.tsx) hidrata sessão e role em cache síncrono no `F5` sem desmontar a página, com revalidação silenciosa em background e skeleton estrutural no [`ProtectedRoute.tsx`](frontend/src/components/security/ProtectedRoute.tsx).
  - **Cálculo Canônico de Score:** [`frontend/src/lib/rtrsScoreUtils.ts`](frontend/src/lib/rtrsScoreUtils.ts) — fonte única de verdade para os 115 critérios ativos (`ativo !== false`), garantindo **100% de paridade numérica** entre Técnico, Gestor, Produtor e relatório PDF.
  - **Shell e Modais Unificados de Auditoria:**
    - [`AuditWorkspaceShell.tsx`](frontend/src/components/auditoria/AuditWorkspaceShell.tsx)
    - [`AuditUnifiedInspectionModal.tsx`](frontend/src/components/auditoria/AuditUnifiedInspectionModal.tsx)
    - [`AuditReadOnlyCriteriosList.tsx`](frontend/src/components/auditoria/AuditReadOnlyCriteriosList.tsx)
    - [`AuditFichaSummaryView.tsx`](frontend/src/components/auditoria/AuditFichaSummaryView.tsx)
    - [`QuestionarioRTRS.tsx`](frontend/src/components/auditoria/QuestionarioRTRS.tsx) (submissão em lote único + suporte a **até 5 anexos por critério** + validação de **10 MB** + tombstones de evidência + sincronização offline)
    - [`RevisaoAuditoria.tsx`](frontend/src/components/auditoria/RevisaoAuditoria.tsx) e [`AuditDetailModal.tsx`](frontend/src/components/auditoria/AuditDetailModal.tsx)
  - **Componentes e Serviços Compartilhados Transversais:**
    - [`documentsService.ts`](frontend/src/services/documentsService.ts) (consolidação única de evidências RTRS, regularizações e docs gerais entre Técnico, Gestor e Produtor)
    - [`EvidencePreviewModal.tsx`](frontend/src/components/ui/EvidencePreviewModal.tsx) (Lightbox padronizado com tamanho fixo responsivo, carregamento suave e galeria/carrossel de múltiplos anexos + PDFs)
    - [`DocumentsExplorer.tsx`](frontend/src/components/documentos/DocumentsExplorer.tsx) (Central documental reutilizada pelos 3 perfis com upload múltiplo e validação de 10 MB)
    - [`PendenciasManagerModal.tsx`](frontend/src/components/pendencias/PendenciasManagerModal.tsx) (Gestão completa de não conformidades + `PendenciaStatusBadge`)
    - [`PageHeader.tsx`](frontend/src/components/ui/PageHeader.tsx) e [`BaseLayout.tsx`](frontend/src/components/layout/BaseLayout.tsx)
  - **Motor Offline-First (2PC) & Reconciliação Segura:** [`offlineDb.ts`](frontend/src/lib/offlineDb.ts) (`reconcileCachedAuditorias` com poda atômica sem perda de itens pendentes), [`syncEngine.ts`](frontend/src/services/syncEngine.ts) (tratamento explícito de `413 EntityTooLarge` sem falso `[Sessão Expirada]`), [`precacheService.ts`](frontend/src/services/precacheService.ts) e [`useNetworkStatus.ts`](frontend/src/hooks/useNetworkStatus.ts) (9 stores Dexie v4).
  - **Motor de Relatório PDF Oficial RTRS:** [`frontend/src/lib/pdf/`](frontend/src/lib/pdf/) (capa, panorama de conformidade, matriz de prazos, critérios detalhados e área de assinaturas).

---

## 3. BANCO DE DADOS REAL NO SUPABASE CLOUD (INTROSPECÇÃO VERIFICADA)

O cliente [`frontend/src/lib/supabase.ts`](frontend/src/lib/supabase.ts) conecta-se ao projeto do Supabase Cloud (`https://<project-ref>.supabase.co`) via `VITE_SUPABASE_URL` e `VITE_SUPABASE_ANON_KEY` (com extração automática do `ref` a partir do JWT quando necessário, e fallback para `http://127.0.0.1:54321` apenas em dev sem variáveis).

### 3.1. Tabelas Ativas no Schema `public` (9 Tabelas de Domínio + PostGIS)

Todas as 9 tabelas de domínio possuem **RLS habilitado (`rls_enabled = true`)** e **46 políticas ativas** com camada **`AS RESTRICTIVE`** (migration `045_enforce_role_rls_policies.sql`):

1. **`perfis`**: `id`, `email`, `nome_completo`, `role` (`gestor` | `tecnico` | `produtor`), `telefone`, `whatsapp`, `cpf_cnpj`, `status` (`Ativo` | `Inativo`), `onboarding_concluido`, `onboarding_etapa`, `created_at`, `updated_at`. *(Trigger `protect_perfis_sensitive_fields` protege `role` e `status`).*
2. **`propriedades`**: `id`, `produtor_id`, `tecnico_id`, `nome_fazenda`, `nome_produtor`, `codigo_car`, `codigo_sigef`, `origem_cadastro`, `municipio`, `area_soja_ha`, `etapa` (`Prospecção` | `Auditoria Prévia` | `Auditoria Oficial`), `geom` (`GEOMETRY`), `created_at`, `updated_at`. *(Trigger `protect_propriedades_privileged_fields` protege `etapa`, `tecnico_id`, `produtor_id`).*
3. **`auditorias`**: `id`, `propriedade_id`, `tecnico_responsavel_id`, `data_agendamento`, `status` (`Autoavaliação`, `Visita de Campo`, `Em Andamento`, `Em Análise`, `Aguardando Aprovação`, `Acompanhamento`, `Certificada`), `etapa`, `created_at`, `updated_at`. *(Não possui `data_realizacao`; usa `updated_at`/`data_agendamento`).*
4. **`perguntas_rtrs`**: **115 critérios oficiais ativos** distribuídos nos 5 Princípios RTRS (`secao`, `numero_criterio`, `enunciado`, `criterio`, `ponderacao`, `orientacao`, `interpretacao_nacional`, `ativo`, `ordem`).
5. **`respostas_auditoria`**: `id`, `auditoria_id`, `pergunta_id`, `conforme`, `nao_se_aplica`, `observacoes` ⚠️ *(PLURAL, nunca `observacao`)*, `evidencia_url`, `evidencias` (`jsonb` — array de até 5 anexos `{ url, uploaded_at, nome, mime_type }`), `evidencia_uploaded_at`, `created_at`, `updated_at`. Constraint única `(auditoria_id, pergunta_id)` e triggers bidirecionais (`050`, `051`).
6. **`pendencias`**: `id`, `propriedade_id`, `auditoria_id`, `titulo`, `descricao`, `status` (`Pendente` | `Em Análise` | `Resolvida`), `prazo`, `evidencia_url`, `resolucao_descricao`, `motivo_rejeicao`, `criado_por`, `tecnico_id`, `created_at`, `updated_at`.
7. **`documentos_propriedade`**: Repositório documental por fazenda (`propriedade_id`, `nome`, `categoria`, `arquivo_url`, `uploaded_by`, timestamps).
8. **`imoveis_car`** (33 colunas geométricas/ambientais, ~84,9 mil linhas / 316 MB) e **`imoveis_sigef`** (16 colunas fundiárias, ~84,3 mil linhas / 111 MB): Bases geográficas PostGIS de Mato Grosso do Sul com **8 índices GIN `pg_trgm`** (`052_optimize_gis_trgm_indexes.sql`) para buscas `ILIKE` rápidas sem *Full Table Scan*.
9. **`spatial_ref_sys`**: Tabela do PostGIS com acesso de API revogado (`047_revoke_api_spatial_ref_sys.sql`).

> **Nota sobre tabelas futuras (`032_etapa1_novas_tabelas_rls.sql`):** As tabelas `prospectos`, `producao_credito`, `grupos_propriedades`, `propriedades_grupos`, `modelos_documentos` e `aceite_termos` existem nas migrations locais, mas **ainda não foram aplicadas no Supabase Cloud**.

### 3.2. Storage, RPCs e Edge Functions no Cloud
- **Plano & Storage Settings (Supabase Cloud PRO):** **Enable image transformation: `ON`** e **Global file size limit: `10 MB`** (espelhado em `MAX_UPLOAD_FILE_SIZE_MB = 10` em [`evidenceService.ts`](frontend/src/lib/evidenceService.ts) com validação imediata na UI antes do envio).
- **Buckets Storage:** `evidencias` (principal, com políticas de `INSERT`/`UPDATE`/`SELECT` em `storage.objects`), `documentos-e-midias` (auxiliar; atualmente sem política `INSERT` própria em `storage.objects`), `auditoria-evidencias` (legado).
- **RPCs Ativas (`SECURITY DEFINER`):** `get_my_role`, `is_active_user`, `check_email_exists`, `check_recovery_eligibility`, `reconciliar_perfil_produtor`, `cadastrar_prospeccao_completa`, `cleanup_duplicate_perfis`, `rls_auto_enable`.
- **Edge Function Ativa no Cloud:** `send-reset-password` (valida Bearer JWT + `role = 'gestor'` + `status != 'Inativo'` antes de emitir `action_link` via `auth.admin.generateLink`). Funções apenas locais em `supabase/functions/`: `invite-user`, `send-interest-email`, `upload-to-gdrive`.

---

## 4. MATRIZ OFICIAL RTRS (115 CRITÉRIOS)

- **Fonte Mestre:** [`base_doc_RTRS/Certificação RTRS.xlsx`](base_doc_RTRS/Certifica%C3%A7%C3%A3o%20RTRS.xlsx) → [`base_doc_RTRS/rtrs_questions.json`](base_doc_RTRS/rtrs_questions.json) → [`supabase/seed_rtrs.sql`](supabase/seed_rtrs.sql).
- **Distribuição por Princípio:** P1 Legislação (`7`), P2 Trabalhista (`34`), P3 Comunidade (`10`), P4 Meio Ambiente (`23`), P5 Boas Práticas (`41`) = **115 critérios**.
- **Sub-itens 5.5.1 (`a`–`e`):** Mantidos individualizados com ponderações próprias (`Imediata` para `a`/`b`, `Curto prazo` para `c`/`d`, `Médio prazo` para `e`).
- **Orientações Nacionais:** Parseadas dinamicamente por `parseOrientacoes()` separando `[INTERPRETAÇÃO NACIONAL - BRASIL]` e `[DIRETRIZES GERAIS]`.

---

## 5. PUBLICAÇÃO ONLINE (GITHUB → VERCEL → SUPABASE)

Consulte o manual completo em [`contexto/06_deploy_github_vercel_e_supabase.md`](contexto/06_deploy_github_vercel_e_supabase.md). Resumo executivo:

1. **Validação:** Rodar `npm.cmd --prefix frontend run build` e garantir 0 erros de TypeScript/Vite.
2. **GitHub:** Fazer commit limpo (excluindo `.env*` e temporários do Office `~$*` / `~WRL*.tmp`) e dar `git push origin main` para `edduardoamorim/MS_SUS_APROSOJA`.
3. **Vercel:** Dispara build automático a partir de **`Root Directory: frontend`**, publica `dist/` com SPA rewrites ([`frontend/vercel.json`](frontend/vercel.json)) e exige `VITE_SUPABASE_URL` + `VITE_SUPABASE_ANON_KEY` nas Environment Variables.
4. **Supabase Auth:** Manter `https://<dominio-vercel>/redefinir-senha` e `https://<dominio-vercel>/**` cadastrados em *Authentication → URL Configuration*.

---

## 6. REGRAS CRÍTICAS DE CONDUTA E GOVERNANÇA

1. **Fluxo Git:** Nunca executar `git commit` ou `git push` sem autorização explícita do usuário; após autorizado, validar build e enviar à `origin/main`.
2. **Segurança e `.env` (`.agents/AGENTS.md`):** Nunca ler, abrir, exibir, logar ou versionar arquivos `.env*`, senhas, tokens JWT ou chaves de API.
3. **Integridade de Dados no Cloud:** Preferir migrations estritamente aditivas e nunca executar comandos destrutivos (`DROP`/`DELETE`/`TRUNCATE`) no banco em produção sem autorização explícita.
4. **Paridade de Score e UI:** Qualquer ajuste em métricas RTRS deve ser feito exclusivamente em [`rtrsScoreUtils.ts`](frontend/src/lib/rtrsScoreUtils.ts) e nos componentes compartilhados de auditoria/documentos/pendências.
