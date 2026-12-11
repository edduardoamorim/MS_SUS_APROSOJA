# 03. Base de Dados Supabase Cloud, PostGIS, Storage e Dexie Offline

Este documento reflete o **estado real verificado diretamente no projeto Supabase Cloud** (PostgreSQL + PostGIS) cruzado com as migrations em `supabase/migrations/` e o banco local offline (`Dexie`).

---

## 1. Diagrama Entidade-Relacionamento (ERD — Produção Cloud)

```mermaid
erDiagram
    PERFIS ||--o{ PROPRIEDADES : "produtor_id (possui)"
    PERFIS ||--o{ PROPRIEDADES : "tecnico_id (acompanha)"
    PERFIS ||--o{ AUDITORIAS : "tecnico_responsavel_id"
    PROPRIEDADES ||--o{ AUDITORIAS : "propriedade_id"
    AUDITORIAS ||--o{ RESPOSTAS_AUDITORIA : "auditoria_id"
    PERGUNTAS_RTRS ||--o{ RESPOSTAS_AUDITORIA : "pergunta_id"
    PROPRIEDADES ||--o{ PENDENCIAS : "propriedade_id"
    PERFIS ||--o{ PENDENCIAS : "criado_por / tecnico_responsavel_id"
    PROPRIEDADES ||--o{ DOCUMENTOS_PROPRIEDADE : "propriedade_id"
    PERFIS ||--o{ DOCUMENTOS_PROPRIEDADE : "criado_por"

    PERFIS {
        uuid id PK
        varchar nome
        varchar email
        varchar role
        varchar regiao
        varchar telefone
        varchar status
        int fazendas_vinculadas
        boolean onboarding_concluido
        jsonb onboarding_respostas
        jsonb onboarding_alertas
    }

    PROPRIEDADES {
        uuid id PK
        uuid produtor_id FK
        uuid tecnico_id FK
        varchar nome_fazenda
        varchar nome_produtor
        varchar codigo_car
        varchar codigo_sigef
        varchar origem_cadastro
        varchar municipio
        numeric area_soja_ha
        varchar etapa
        geometry geom
    }

    AUDITORIAS {
        uuid id PK
        uuid propriedade_id FK
        uuid tecnico_responsavel_id FK
        timestamptz data_agendamento
        varchar status
        varchar etapa
    }

    PERGUNTAS_RTRS {
        uuid id PK
        varchar secao
        varchar numero_criterio
        text criterio
        text enunciado
        varchar ponderacao
        text orientacao
        boolean ativo
        int ordem
    }

    RESPOSTAS_AUDITORIA {
        uuid id PK
        uuid auditoria_id FK
        uuid pergunta_id FK
        boolean conforme
        boolean nao_se_aplica
        text observacoes
        text evidencia_url
        jsonb evidencias
        timestamptz evidencia_uploaded_at
    }

    PENDENCIAS {
        uuid id PK
        uuid propriedade_id FK
        uuid tecnico_responsavel_id FK
        uuid criado_por FK
        varchar titulo
        text descricao
        varchar status
        date prazo
        text resolucao_descricao
        text motivo_rejeicao
        text evidencia_url
    }

    DOCUMENTOS_PROPRIEDADE {
        uuid id PK
        uuid propriedade_id FK
        uuid criado_por FK
        varchar nome
        varchar categoria
        text arquivo_url
    }
```

---

## 2. Extensões Ativas no Supabase Cloud

| Extensão | Versão | Schema | Finalidade |
| :--- | :---: | :---: | :--- |
| `postgis` | `3.3.7` | `public` | Armazenamento e consultas espaciais de polígonos (`SRID 4326`) |
| `pg_trgm` | `1.6` | `public` | Índices GIN trigram (`gin_trgm_ops`) para buscas `ILIKE` rápidas em CAR/SIGEF (`052`) |
| `pgcrypto` | `1.3` | `extensions` | Criptografia, geração de hashes e suporte a autenticação |
| `uuid-ossp` | `1.1` | `extensions` | Geração de chaves primárias UUID |
| `supabase_vault` | `0.3.1` | `vault` | Cofre gerenciado de segredos do Postgres |
| `pg_stat_statements` | `1.11` | `extensions` | Monitoramento de performance de queries SQL |
| `plpgsql` | `1.0` | `pg_catalog` | Linguagem procedural para funções RPC e triggers |

---

## 3. Catálogo Integral das Tabelas em Produção (`public`)

Todas as **9 tabelas de domínio** possuem **RLS ativado (`rls_enabled = true`)**.

### 3.1. `public.perfis`
Usuários da plataforma sincronizados com `auth.users`.
- **PK:** `id (uuid)`
- **Colunas:** `id`, `nome (varchar)`, `email (varchar)`, `role (varchar: gestor | tecnico | produtor)`, `regiao (varchar)`, `telefone (varchar)`, `fazendas_vinculadas (integer)`, `status (varchar: Ativo | Inativo)`, `onboarding_concluido (boolean)`, `onboarding_respostas (jsonb)`, `onboarding_alertas (jsonb)`, `created_at (timestamptz)`, `updated_at (timestamptz)`.
- **Trigger ativo:** `protect_perfis_sensitive_fields` (`BEFORE INSERT OR UPDATE` → `trg_protect_perfis_sensitive_fields()`).

### 3.2. `public.propriedades`
Cadastro fundiário e geoespacial das propriedades rurais.
- **PK:** `id (uuid)`
- **Colunas:** `id`, `produtor_id (uuid)`, `tecnico_id (uuid)`, `nome_fazenda (varchar)`, `nome_produtor (varchar)`, `codigo_car (varchar)`, `codigo_sigef (varchar)`, `origem_cadastro (varchar: CAR | SIGEF | KML | Mapa | Manual)`, `municipio (varchar)`, `area_soja_ha (numeric)`, `etapa (varchar: Prospecção | Auditoria Prévia | Auditoria Oficial)`, `geom (geometry PostGIS SRID 4326)`, `created_at (timestamptz)`, `updated_at (timestamptz)`.
- **Trigger ativo:** `protect_propriedades_privileged_fields` (`BEFORE UPDATE` → `trg_protect_propriedades_privileged_fields()`).
- **Atenção:** Não existe coluna `status_certificacao` nesta tabela; o status atual é derivado da tabela `auditorias`.

### 3.3. `public.auditorias`
Eventos de autoavaliação, vistoria técnica e certificação de cada fazenda.
- **PK:** `id (uuid)`
- **Colunas:** `id`, `propriedade_id (uuid)`, `tecnico_responsavel_id (uuid)`, `data_agendamento (timestamptz)`, `status (varchar)`, `etapa (varchar)`, `created_at (timestamptz)`, `updated_at (timestamptz)`.
- **Valores usuais de `status`:** `'Autoavaliação'`, `'Em Andamento'`, `'Visita de Campo'`, `'Aguardando Aprovação'`, `'Em Análise'`, `'Acompanhamento'`, `'Certificada'`.

### 3.4. `public.perguntas_rtrs`
Catálogo dos **115 critérios oficiais RTRS**.
- **PK:** `id (uuid)`
- **Colunas:** `id`, `secao (varchar)`, `numero_criterio (varchar)`, `criterio (text)`, `enunciado (text)`, `ponderacao (varchar: Imediata | Curto Prazo | Médio Prazo)`, `orientacao (text)`, `ativo (boolean)`, `ordem (integer)`, `created_at (timestamptz)`.
- **Padrão do campo `orientacao`**: pode conter blocos delimitados por `[INTERPRETAÇÃO NACIONAL - BRASIL]` e `[DIRETRIZES GERAIS]`, interpretados automaticamente pelo frontend.

### 3.5. `public.respostas_auditoria`
Respostas e evidências de cada indicador avaliado em campo ou autoavaliação.
- **PK:** `id (uuid)` | **Unique:** `(auditoria_id, pergunta_id)`
- **Colunas:** `id`, `auditoria_id (uuid)`, `pergunta_id (uuid)`, `conforme (boolean)`, `nao_se_aplica (boolean)`, `observacoes (text)` *(atenção: sempre no **plural**)*, `evidencia_url (text)`, `evidencias (jsonb NOT NULL DEFAULT '[]')` *(até 5 anexos por critério)*, `evidencia_uploaded_at (timestamptz)`, `created_at (timestamptz)`, `updated_at (timestamptz)`.
- **Triggers ativos:** sincronização automática de `evidencia_uploaded_at` (`050`) e sincronização bidirecional entre `evidencia_url` e `evidencias` (`051`).

### 3.6. `public.pendencias`
Apontamentos de não conformidades, ajustes solicitados pelo Gestor e comprovações de regularização enviadas pelo Produtor.
- **PK:** `id (uuid)`
- **Colunas:** `id`, `propriedade_id (uuid)`, `titulo (varchar)`, `descricao (text)`, `status (varchar: Pendente | Em Análise | Resolvida)`, `prazo (date)`, `evidencia_url (text)`, `resolucao_descricao (text)`, `motivo_rejeicao (text)`, `criado_por (uuid)`, `tecnico_responsavel_id (uuid)`, `created_at (timestamptz)`, `updated_at (timestamptz)`.
- **Convenção interna:** Ajustes solicitados na reprovação do Gestor recebem prefixo `[AJUSTE GESTOR]` no `titulo` e são filtrados da visão do produtor quando internos.

### 3.7. `public.documentos_propriedade`
Documentos gerais anexados por propriedade (`CAR`, `LAU`, `EPI`, `Contrato`, `Outros`).
- **PK:** `id (uuid)`
- **Colunas:** `id`, `propriedade_id (uuid)`, `nome (varchar)`, `categoria (varchar)`, `arquivo_url (text)`, `criado_por (uuid)`, `created_at (timestamptz)`, `updated_at (timestamptz)`.

### 3.8. `public.imoveis_car` e `public.imoveis_sigef` (Bases Geoespaciais Auxiliares)
- **`imoveis_car` (33 colunas, ~84.922 registros / 316 MB, `rls = true`)**: malha fundiária SICAR/CAR de MS (`cod_imovel`, `codigosica`, `numerocar`, `municipio`, `uf`, `area_total_ha`, `area_ha`, `situacao_cadastral`, `geom`, entre outras), consultada ao digitar o código CAR no cadastro de propriedades. Possui **5 índices GIN `pg_trgm`** (`cod_imovel`, `codigosica`, `numerocar`, `nomeprop_1`, `nome_imovel`) além dos B-Tree e GiST (`052_optimize_gis_trgm_indexes.sql`).
- **`imoveis_sigef` (16 colunas, ~84.298 registros / 111 MB, `rls = true`)**: parcelas certificadas SIGEF/INCRA (`parcela_co`, `codigo_imo`, `municipio_`, `uf`, `area_area_`, `status`, `geom`, etc.). Possui **3 índices GIN `pg_trgm`** (`parcela_co`, `codigo_imo`, `nome_area`) além dos B-Tree e GiST (`052`).
- **`spatial_ref_sys`**: tabela interna do PostGIS (`rls = false`, catálogo SRID).

### 3.9. Diferença entre Migrations Locais e Supabase Cloud
As tabelas definidas na migration local `032_etapa1_novas_tabelas_rls.sql` (`prospectos`, `producao_credito`, `grupos_propriedades`, `propriedades_grupos`, `modelos_documentos`, `aceite_termos`) existem nos scripts locais em `supabase/migrations/`, mas **não estão provisionadas no Supabase Cloud atual**. Antes de ativar módulos futuros que dependam delas (como assinatura de termos na tabela `aceite_termos`), a respectiva migration aditiva deverá ser aplicada no Cloud.

---

## 4. Funções RPC e Triggers Ativos no Supabase Cloud

| Nome | Tipo / Assinatura | `SECURITY DEFINER` | Finalidade |
| :--- | :--- | :---: | :--- |
| `cadastrar_prospeccao_completa` | `(produtor_option, produtor_id, novo_produtor, propriedades_list, tecnico_id, auto_schedule) → jsonb` | Sim | Cadastro transacional atômico de produtor + múltiplas fazendas + auditorias iniciais |
| `reconciliar_perfil_produtor` | `(p_auth_id, p_email, p_nome, p_telefone, p_regiao, p_role) → jsonb` | Sim | Reconcilia `auth.users`, `perfis` e propriedades vinculadas evitando perfis duplicados |
| `check_email_exists` | `(p_email text) → boolean` | Sim | Verifica existência de e-mail cadastrado sem expor a tabela `perfis` |
| `check_recovery_eligibility` | `(p_email text) → jsonb` | Sim | Retorna `{ exists, has_profile, active }` para validação segura no `/esqueci-a-senha` |
| `get_my_role` | `() → text` | Sim | Retorna a role do usuário autenticado (`gestor`, `tecnico`, `produtor`) para uso em RLS |
| `is_active_user` | `() → boolean` | Sim | Confirma que o usuário autenticado possui conta ativa (`status != 'Inativo'`) |
| `cleanup_duplicate_perfis` | `() → void` | Não | Rotina de saneamento de registros duplicados em `perfis` |
| `trg_protect_perfis_sensitive_fields` | `TRIGGER (BEFORE INSERT/UPDATE em perfis)` | Sim | Bloqueia alteração não autorizada de `role` e `status` por usuários não-gestores |
| `trg_protect_propriedades_privileged_fields` | `TRIGGER (BEFORE UPDATE em propriedades)` | Sim | Impede produtores de alterarem campos de governança (`etapa`, `tecnico_id`) |
| `rls_auto_enable` | `EVENT TRIGGER` | Sim | Garante ativação automática de RLS em novas tabelas criadas no schema `public` |

---

## 5. Supabase Storage (Buckets Ativos no Cloud — Plano PRO)

> **Configuração Global no Painel (*Storage → Files → Settings*):**
> - **Enable image transformation:** `ON` (otimização e redimensionamento de imagens em voo).
> - **Global file size limit:** **`10 MB`** (`file_size_limit = null` nos buckets herda esse teto global; arquivos acima de 10 MB recebem `413 EntityTooLarge`). O frontend valida esse limite antes do envio em [`evidenceService.ts`](../frontend/src/lib/evidenceService.ts) (`MAX_UPLOAD_FILE_SIZE_MB = 10`) com aviso claro ao usuário.

| Bucket | Visibilidade Atual | Políticas de Upload (`INSERT`) | Uso na Aplicação |
| :--- | :---: | :---: | :--- |
| `evidencias` | Público | Ativa (`authenticated` / `anon` + `is_active_user()`) | **Bucket principal** de fotos/PDFs das respostas RTRS, pendências e documentos gerais |
| `documentos-e-midias` | Público | Sem política `INSERT` ativa no Cloud | Bucket auxiliar (não usado para `413` nem erros RLS) |
| `auditoria-evidencias` | Público | Legado | Bucket auxiliar legado mantido para compatibilidade de URLs históricas |

> **Recomendação de Produção:** Ver checklist de hardening em [`04_seguranca_e_rls.md`](./04_seguranca_e_rls.md) sobre migração futura para buckets privados com *Signed URLs*. Caso aumente o *Global file size limit* no painel do Supabase, atualize `MAX_UPLOAD_FILE_SIZE_MB` em `frontend/src/lib/evidenceService.ts`.

---

## 6. Schema do Banco Offline Local (Dexie / IndexedDB v4)

Definido em [`frontend/src/lib/offlineDb.ts`](../frontend/src/lib/offlineDb.ts) sob o banco `MSSustentavelLocalDB`:

| Store IndexedDB | Chave Primária & Índices | Papel |
| :--- | :--- | :--- |
| `sync_journal` | `++id, [auditoria_id+pergunta_id], auditoria_id, status, created_at` | Journal atômico (WAL) de respostas, múltiplos anexos (`pending_attachments`), `removed_urls` e exclusões (`is_explicit_delete`) |
| `outbox_mutations` | `++id, client_mutation_id, table, status, created_at, next_retry_at, [table+status]` | Fila genérica de mutações offline (`insert`, `update`, `upsert`, `delete`) com backoff |
| `outbox_files` | `id, client_mutation_id, bucket, status, created_at, next_retry_at` | Fila dedicada de arquivos binários aguardando upload para o Storage |
| `cached_perguntas` | `id, secao, numero_criterio, ordem` | Cache local dos 115 critérios RTRS |
| `cached_auditorias` | `id, propriedade_id, tecnico_responsavel_id, status, data_agendamento, updated_at` | Cache local de auditorias/fazendas, reconciliado atomicamente via `reconcileCachedAuditorias` sem perder dados offline |
| `cached_respostas` | `[auditoria_id+pergunta_id], auditoria_id, pergunta_id` | Espelho local das respostas (`evidencias`, `evidencia_uploaded_at`) para leitura instantânea (0ms) |
| `cached_pendencias` | `id, propriedade_id, auditoria_id, status` | Cache local de pendências por fazenda (`reconcileCachedPendencias`) |
| `read_cache` | `key, updated_at` | Cache chave-valor (`tecnico_propriedades`, `tecnico_map_geojson_<userId>`, `tecnico_documentos_unified`) |
| `app_metadata` | `key` | Metadados de controle (ex.: timestamp da última preparação do Modo Campo) |
