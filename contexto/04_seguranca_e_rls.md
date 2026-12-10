# 04. Segurança, Autenticação e Row Level Security (RLS)

A plataforma **MS Sustentável (APROSOJA/MS)** manipula dados fundiários, ambientais e cadastrais sensíveis (como códigos CAR/SIGEF, documentos comprobatórios, contatos de produtores e laudos de auditoria RTRS). Por isso, o controle de acesso **não confia no frontend React**: toda autorização é aplicada diretamente no PostgreSQL 17 (Supabase Cloud) por meio de **Políticas RLS `AS RESTRICTIVE`**, **Triggers de Proteção de Colunas** e **Edge Functions autenticadas**.

---

## 1. Arquitetura de Defesa em Profundidade

```mermaid
flowchart TD
    Browser[Frontend React / PWA] -->|JWT Bearer Token| Auth[Supabase Auth / GoTrue]
    Browser -->|PostgREST + JWT| RLS[PostgreSQL 17 - RLS Guard Policies]
    Browser -->|POST + Bearer JWT| Edge[Edge Function: send-reset-password]

    subgraph Guardrails no Banco de Dados
        RLS --> Helpers[get_my_role() & is_active_user()]
        RLS --> Restrictive[Políticas AS RESTRICTIVE por Tabela]
        Restrictive --> Triggers[Triggers BEFORE INSERT/UPDATE]
        Triggers --> Data[(Tabelas public.*)]
    end

    Edge -->|Valida JWT + role=gestor + status!=Inativo| AdminAPI[supabaseAdmin.auth.admin]
```

### Por que Políticas `AS RESTRICTIVE`?

Na migration [`045_enforce_role_rls_policies.sql`](../supabase/migrations/045_enforce_role_rls_policies.sql) (aplicada em produção no Supabase Cloud como `20261126203256_enforce_role_rls_restrictive_policies`), todas as 9 tabelas de domínio receberam guardas explícitas criadas com `AS RESTRICTIVE`.

No PostgreSQL, políticas `PERMISSIVE` são combinadas com **OR**, enquanto políticas `RESTRICTIVE` são combinadas com **AND** sobre o resultado final. Isso significa que:
- Mesmo que exista uma política permissiva legada mais ampla em alguma tabela, **nenhuma operação é autorizada se violar a guarda `RESTRICTIVE`**.
- Permite blindar integralmente o banco em produção sem operações destrutivas (`DROP POLICY`) em migrations aditivas.

---

## 2. Funções Auxiliares `SECURITY DEFINER`

Todas as funções críticas usam `SECURITY DEFINER` com `SET search_path = public` para evitar ataques de *search_path hijacking* e impedir recursão infinita de RLS (problema historicamente resolvido na migration `010`).

| Função | Assinatura / Retorno | Responsabilidade |
|--------|----------------------|------------------|
| `get_my_role()` | `RETURNS text` | Resolve o papel (`gestor`, `tecnico`, `produtor`) do usuário autenticado via `perfis.id = auth.uid()` ou fallback por e-mail em `auth.jwt()`, **exigindo `COALESCE(status, 'Ativo') <> 'Inativo'`**. Usuários inativos recebem `NULL`. |
| `is_active_user()` | `RETURNS boolean` | Retorna `true` apenas se `auth.uid() IS NOT NULL` e `get_my_role() IS NOT NULL`. Bloqueia imediatamente contas inativadas em todas as consultas. |
| `check_email_exists(email_input)` | `RETURNS boolean` | Verifica se um e-mail já está cadastrado no fluxo de autocadastro sem expor registros da tabela `perfis`. |
| `check_recovery_eligibility(p_email)` | `RETURNS jsonb` | Valida no fluxo "Esqueci minha senha" se o e-mail existe e está ativo (`eligible`, `reason`), sem vazar metadados sensíveis do perfil. |
| `reconciliar_perfil_produtor()` | `RETURNS void` | Vincula automaticamente o `auth.uid()` recém-autenticado ao registro pré-existente de `perfis` e suas `propriedades` quando a fazenda foi prospectada previamente por um técnico antes do produtor criar conta. |
| `cadastrar_prospeccao_completa(...)` | `RETURNS jsonb` | Operação transacional controlada que cria/vincula perfil de produtor, propriedade e auditoria inicial em uma única chamada. |
| `cleanup_duplicate_perfis()` | `RETURNS void` | Rotina de saneamento para consolidar perfis duplicados por e-mail durante migrações ou reconciliações. |

---

## 3. Triggers de Proteção de Colunas Privilegiadas

Mesmo quando um usuário tem permissão `UPDATE` em uma linha (por exemplo, o próprio perfil ou a própria fazenda), triggers `BEFORE INSERT/UPDATE` impedem escalação de privilégio e adulteração de campos administrativos:

1. **`protect_perfis_sensitive_fields` (`BEFORE INSERT OR UPDATE ON public.perfis`)**
   - Executa `trg_protect_perfis_sensitive_fields()`.
   - Se o chamador **não** for `gestor` (nem `service_role`/`postgres`):
     - Em `INSERT`: força `NEW.role := 'produtor'` e `NEW.status := 'Ativo'` (para técnicos criando produtores na prospecção, mantém `NEW.role := 'produtor'`).
     - Em `UPDATE`: sobrescreve `NEW.role := OLD.role` e `NEW.status := OLD.status`, impedindo que um produtor ou técnico promova a si mesmo a `gestor` ou reative uma conta bloqueada.

2. **`protect_propriedades_privileged_fields` (`BEFORE UPDATE ON public.propriedades`)**
   - Executa `trg_protect_propriedades_privileged_fields()`.
   - Se o chamador for `produtor`, preserva obrigatoriamente `NEW.etapa := OLD.etapa`, `NEW.tecnico_id := OLD.tecnico_id` e `NEW.produtor_id := OLD.produtor_id`.
   - O produtor pode editar dados cadastrais permitidos (como telefone/detalhes), mas **nunca** pode avançar a etapa de certificação ou transferir titularidade/técnico responsável.

3. **`check_propriedade_pendencias` (Migration `019`)**
   - Impede a homologação de certificação caso existam pendências abertas (`status <> 'Resolvida'`).

---

## 4. Matriz Real de Políticas RLS no Supabase Cloud

O banco em produção possui **46 políticas ativas** nas **9 tabelas de domínio** (todas com `rls_enabled = true`). A tabela do PostGIS `spatial_ref_sys` tem acesso de API revogado (`047_revoke_api_spatial_ref_sys.sql`).

| Tabela | Guardas `RESTRICTIVE` Ativas | Produtor | Técnico de Campo | Gestor |
|--------|------------------------------|----------|------------------|--------|
| `perfis` | `rls_guard_perfis_{sel,ins,upd,rem}` | Lê e edita apenas o próprio perfil (sem alterar `role`/`status`). Sem `DELETE`. | Lê perfis operacionais, insere apenas novos `produtor` (prospecção) e edita próprio perfil. Sem `DELETE`. | Acesso total (`SELECT`, `INSERT`, `UPDATE`, `DELETE`). |
| `propriedades` | `rls_guard_propriedades_{sel,ins,upd,rem}` | Lê e atualiza apenas fazendas onde é titular (`produtor_id = auth.uid()` ou e-mail vinculado), sem alterar `etapa`/`tecnico_id`. Sem `DELETE`. | Lê todas as propriedades colaborativas; cria propriedades (prospecção) e atualiza fazendas de sua operação. | Acesso total. |
| `auditorias` | `rls_guard_auditorias_{sel,ins,upd,rem}` | Lê apenas auditorias das próprias propriedades e pode atualizar status permitido na autoavaliação. | Lê, cria e atualiza auditorias das propriedades em campo. | Acesso total (inclusive deliberação e homologação). |
| `respostas_auditoria` | `rls_guard_respostas_{sel,ins,upd,rem}` | Lê respostas das próprias auditorias; edita apenas durante fase de autoavaliação permitida. | Lê, insere, atualiza e remove evidências/respostas das auditorias em campo. | Acesso total. |
| `pendencias` | `rls_guard_pendencias_{sel,ins,upd,rem}` | Lê pendências de suas propriedades e atualiza evidência/justificativa de resolução (submetendo para `Em Análise`). | Cria, lê, atualiza e aprova/rejeita pendências em campo. | Acesso total (inclusive exclusão). |
| `documentos_propriedade` | `rls_guard_documentos_{sel,ins,upd,rem}` | Lê, envia e gerencia documentos apenas das próprias propriedades (blindado pela migration `045`, corrigindo a política aberta da `044`). | Lê e gerencia documentos das propriedades atendidas. | Acesso total. |
| `perguntas_rtrs` | `rls_guard_perguntas_{ins,upd,rem}` | Apenas leitura (`SELECT`) do catálogo oficial de 115 critérios. | Apenas leitura (`SELECT`). | Leitura e escrita completa (CRUD de critérios). |
| `imoveis_car` | `rls_guard_car_{ins,upd,rem}` + leitura pública | Leitura para autocompletar/mapa geográfico. Escrita bloqueada. | Leitura para mapa e prospecção. Escrita bloqueada. | Leitura e gestão administrativa. |
| `imoveis_sigef` | `rls_guard_sigef_{ins,upd,rem}` + leitura pública | Leitura para autocompletar/mapa geográfico. Escrita bloqueada. | Leitura para mapa e prospecção. Escrita bloqueada. | Leitura e gestão administrativa. |

> **Nota sobre tabelas da migration local `032`:** As tabelas `prospectos`, `producao_credito`, `grupos_propriedades`, `propriedades_grupos`, `modelos_documentos` e `aceite_termos` existem apenas nas migrations locais (`supabase/migrations/032_etapa1_novas_tabelas_rls.sql`) e **ainda não foram aplicadas no Supabase Cloud**. Quando forem aplicadas, devem herdar as mesmas funções `get_my_role()` / `is_active_user()` e guardas `RESTRICTIVE`.

---

## 5. Autenticação, Sessão e Recuperação de Senha

### 5.1. Autenticação Real (Zero Fallback Inseguro)
- **Remoção do legado de desenvolvimento:** Os antigos mecanismos de fallback em memória (`TEST_USERS` e `setFallbackSession`) foram **removidos** do `AuthContext.tsx` e do `Login.tsx`.
- Todo login exige autenticação criptográfica real via `supabase.auth.signInWithPassword()`.
- Após o login, o `AuthContext` carrega o registro correspondente em `public.perfis`. Caso `status === 'Inativo'`, a sessão é encerrada imediatamente (`signOut`) com alerta de acesso bloqueado.
- Para produtores que realizaram autocadastro após terem sua fazenda cadastrada por um técnico, o cliente invoca `reconciliar_perfil_produtor()` para unificar o vínculo do `auth.uid()`.

### 5.2. Fluxo de Autocadastro (`/cadastro`)
1. O produtor preenche dados pessoais e informações da propriedade.
2. O frontend consulta `check_email_exists` antes de submeter.
3. Cria a conta no Supabase Auth (`signUp`) e inicializa o perfil (`produtor`) + propriedade + trilha de onboarding guiado.

### 5.3. Fluxo de Recuperação de Senha (Autosserviço + Administrativo)

O sistema suporta dois caminhos seguros de redefinição de senha:

1. **Autosserviço pelo Usuário (`/esqueci-a-senha` → `/redefinir-senha`)**:
   - O usuário informa o e-mail em `ForgotPassword.tsx`.
   - O sistema consulta a RPC `check_recovery_eligibility(p_email)` (migration `049_password_recovery_rpc.sql`) para verificar se a conta existe e não está `Inativo`.
   - Envia e-mail oficial via `supabase.auth.resetPasswordForEmail(email, { redirectTo: '<origin>/redefinir-senha' })`.
   - Ao clicar no link recebido, o componente global `PasswordRecoveryRedirector` em `App.tsx` intercepta o evento `PASSWORD_RECOVERY` ou hash/token na URL e garante o redirecionamento imediato para `/redefinir-senha` (`ResetPassword.tsx`), onde `supabase.auth.updateUser({ password })` conclui a troca.

2. **Link Administrativo pelo Gestor (Edge Function `send-reset-password`)**:
   - Na tela [`GestorUsuarios.tsx`](../frontend/src/pages/gestor/GestorUsuarios.tsx), um Gestor ativo pode gerar um link de redefinição de senha para qualquer usuário ativo.
   - A Edge Function [`supabase/functions/send-reset-password/index.ts`](../supabase/functions/send-reset-password/index.ts) está publicada como `ACTIVE` no Supabase Cloud (`verify_jwt: false` no gateway para evitar rejeições de CORS/preflight, realizando **validação estrita manual dentro da função**):
     1. Exige cabeçalho `Authorization: Bearer <jwt>`.
     2. Valida o token chamando `supabaseAdmin.auth.getUser(jwt)`.
     3. Consulta `public.perfis` com `service_role` e exige `role === 'gestor'` e `status !== 'Inativo'` (retorna `403 Forbidden` caso contrário).
     4. Verifica se o usuário-alvo não está `Inativo` (retorna `400`).
     5. Chama `supabaseAdmin.auth.admin.generateLink({ type: 'recovery', email, options: { redirectTo } })` e devolve o `action_link` apenas ao gestor autenticado.

---

## 6. Política de Confidencialidade de Credenciais e `.env`

O projeto adota regras rígidas documentadas em [`.agents/AGENTS.md`](../.agents/AGENTS.md) e protegidas pelo [`.gitignore`](../.gitignore):
- Arquivos `.env`, `.env.*`, `*.env`, `keys.env` e `mcp_config.json` **nunca** são versionados no Git.
- Chaves privilegiadas (`SUPABASE_SERVICE_ROLE_KEY`, senhas de banco e chaves privadas) existem exclusivamente no painel de **Secrets** do Supabase Cloud (Edge Functions) e jamais entram no bundle do frontend.
- Nenhuma documentação, commit ou log deve conter tokens JWT reais, senhas ou chaves de API.

---

## 7. Checklist de Hardening para Produção

Antes de liberar a plataforma em escala estadual com dados produtivos completos, acompanhar os itens abaixo:

| Prioridade | Item | Estado Atual | Ação Recomendada |
|------------|------|--------------|------------------|
| **Alta** | RLS `RESTRICTIVE` nas 9 tabelas de domínio | **Implementado (Cloud)** | Manter revisão contínua ao criar novas tabelas (ex.: migration `032`). |
| **Alta** | Remoção de login fallback / contas hardcoded | **Implementado** | Manter apenas autenticação real Supabase Auth. |
| **Alta** | `VITE_GEMINI_API_KEY` no cliente | Exposta no bundle Vite | **Migrar** chamadas da API Gemini (`aiService.ts`) para uma Edge Function autenticada (ex.: `gemini-briefing`), removendo a chave do frontend. |
| **Alta** | Buckets de Storage (`evidencias`, `documentos-e-midias`, `auditoria-evidencias`) | Atualmente `public = true` | **Converter para Privados** (`public = false`) com políticas RLS em `storage.objects` e emissão de `Signed URLs` temporárias no frontend. |
| **Média** | URLs de Redirect do Supabase Auth | Necessita conferência por domínio | Cadastrar explicitamente o domínio Vercel de produção (`https://<dominio>/redefinir-senha` e `https://<dominio>/**`) em *Authentication → URL Configuration* e restringir origens abertas. |
| **Média** | CORS na Edge Function `send-reset-password` | `Access-Control-Allow-Origin: *` | Restringir para a lista de domínios oficiais (produção Vercel + domínio institucional) após estabilização. |
| **Média** | Criação de usuários por convite | `invite-user` existe apenas localmente | Publicar a Edge Function `invite-user` no Cloud para padronizar convites de técnicos e gestores com auditoria oficial. |
