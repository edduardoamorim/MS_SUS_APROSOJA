# 02. Arquitetura Frontend, Motor Offline/PWA e Inventário de Arquivos

## 1. Visão Geral da Arquitetura

O **MS Sustentável** adota uma arquitetura **Serverless SPA + PWA Offline-First**, desacoplando a interface web (hospedada na **Vercel**) da camada de dados, autenticação, armazenamento e funções serverless (hospedadas no **Supabase Cloud**).

```mermaid
flowchart TD
    subgraph Client ["Navegador / Celular (PWA + Offline-First)"]
        UI["React 19 + TypeScript 6 + Tailwind CSS 4"]
        SW["Workbox Service Worker (vite-plugin-pwa)"]
        DEXIE["Dexie 4 / IndexedDB (MSSustentavelLocalDB - 9 stores)"]
        SYNC["syncEngine.ts (2PC / Journal Atômico)"]
        PDF["Engine PDF (jsPDF + jspdf-autotable)"]
        UI <--> DEXIE
        DEXIE <--> SYNC
        UI --> PDF
        UI <--> SW
    end

    subgraph Edge ["Hospedagem Frontend"]
        VERCEL["Vercel CDN (SPA Rewrite via vercel.json)"]
    end

    subgraph Cloud ["Supabase Cloud (Backend as a Service)"]
        AUTH["Supabase Auth (JWT + Recovery)"]
        REST["PostgREST API + Realtime"]
        PG["PostgreSQL + PostGIS 3.3.7 (RLS Guardas Restrictive)"]
        STG["Supabase Storage (evidencias / documentos-e-midias)"]
        FN["Edge Functions Deno (send-reset-password)"]
        REST <--> PG
        FN <--> AUTH
        FN <--> PG
    end

    subgraph Ext ["Serviços Externos"]
        GEMINI["Google Gemini API (Briefing & Plano IA)"]
        CARTO["Carto Basemaps (Tiles MapLibre GL)"]
    end

    Client -->|"HTTPS Assets"| VERCEL
    SYNC <-->|"HTTPS + JWT"| REST
    SYNC <-->|"Upload/Delete Blobs"| STG
    UI <-->|"Login / Reset"| AUTH
    UI -->|"Ações Admin"| FN
    UI -->|"Prompt IA"| GEMINI
    UI -->|"Map Tiles"| CARTO
```

---

## 2. Stack Tecnológico Exato (`frontend/package.json`)

| Categoria | Pacote | Versão | Função na Plataforma |
| :--- | :--- | :---: | :--- |
| **Core UI** | `react` / `react-dom` | `19.2.6` | Biblioteca de interface reativa |
| **Linguagem** | `typescript` | `~6.0.2` | Tipagem estrita em tempo de compilação (`tsc -p tsconfig.app.json --noEmit`) |
| **Bundler** | `vite` | `8.0.12` | Dev server HMR (porta `5173`) e build otimizado de produção |
| **Estilização** | `tailwindcss` / `@tailwindcss/vite` | `4.3.1` | Design System institucional (`#1B7547` verde Aprosoja, `#C59B27` dourado) |
| **Roteamento** | `react-router-dom` | `7.18.0` | Rotas aninhadas, SPA navigation e `ProtectedRoute` |
| **PWA & Cache** | `vite-plugin-pwa` / `workbox-window` | `1.3.0` / `7.4.1` | Manifesto instalável, Service Worker auto-update e precache de assets |
| **Banco Local** | `dexie` | `4.4.6` | IndexedDB estruturado para operação offline em campo |
| **Backend SDK** | `@supabase/supabase-js` | `2.108.2` | Auth, PostgREST, Storage, Realtime e invocação de Edge Functions |
| **Mapas & GIS** | `maplibre-gl` / `react-map-gl` | `5.24.0` / `8.1.1` | Renderização vetorial de polígonos CAR/SIGEF/KML |
| **Parsers GIS** | `jszip` / `shapefile` | `3.10.1` / `0.6.6` | Leitura de arquivos SHP/KMZ/KML no navegador |
| **Relatórios PDF** | `jspdf` / `jspdf-autotable` | `4.2.1` / `5.0.9` | Geração do Relatório Oficial RTRS com matriz de prazos e evidências |
| **Interação & Ícones** | `@hello-pangea/dnd` / `lucide-react` | `18.0.1` / `1.21.0` | Drag-and-drop na matriz RTRS e iconografia vetorial |
| **IA Generativa** | `@google/generative-ai` | `0.24.1` | Briefing Executivo (Gestor) e Plano de Adequação RTRS (Produtor) |

---

## 3. Arquitetura de Rotas e Layouts (`frontend/src/App.tsx`)

A árvore de providers envolve toda a aplicação na ordem: `ToastProvider` → `AuthProvider` → `SyncProvider` → `BrowserRouter` → `PasswordRecoveryRedirector`.

| Grupo | Layout / Guarda | Rotas | Descrição |
| :--- | :--- | :--- | :--- |
| **Públicas** | `PublicLayout` | `/`, `/termos`, `/privacidade`, `/login`, `/cadastro`, `/esqueci-a-senha`, `/redefinir-senha`, `/unauthorized` | Páginas institucionais e autenticação |
| **Compartilhada** | `BaseLayout` + `ProtectedRoute` (`produtor`, `tecnico`, `gestor`) | `/app/perfil` | Configurações de conta, dados pessoais e alteração de senha |
| **Produtor** | `BaseLayout` + `ProtectedRoute` (`produtor`) | `/app/produtor` (`?tab=mapa \| pendencias \| documentacao`) | Portal do Produtor Rural |
| **Técnico** | `BaseLayout` + `ProtectedRoute` (`tecnico`) | `/app/tecnico` (`?tab=mapa \| auditorias \| documentacao`) | Portal do Técnico de Campo (Offline-First) |
| **Gestor** | `BaseLayout` + `ProtectedRoute` (`gestor`) + `GestorLayout` | `/app/gestor`, `/app/gestor/propriedades`, `/app/gestor/auditorias`, `/app/gestor/documentos`, `/app/gestor/mapa`, `/app/gestor/usuarios`, `/app/gestor/questionario` | Painel Administrativo completo (7 módulos) |
| **Compatibilidade** | `<Navigate replace />` | `/produtor/*`, `/tecnico/*`, `/gestor/*`, `/perfil`, `*` | Redirecionamentos automáticos para as rotas atuais |

> **`PasswordRecoveryRedirector`**: Escuta parâmetros `type=recovery` / `error_code=otp_expired` na URL e o evento `PASSWORD_RECOVERY` do Supabase Auth, garantindo que qualquer link de recuperação enviado por e-mail aterrisse corretamente em `/redefinir-senha`.

---

## 4. Motor Offline-First, PWA e Sincronização Atômica (2PC)

Projetado para técnicos que realizam vistorias em fazendas sem sinal de celular.

### 4.1. Divisão de Responsabilidades (Service Worker vs. Dexie)
Conforme configurado em [`frontend/vite.config.ts`](../frontend/vite.config.ts):
- **Workbox Service Worker (`dist/sw.js`)**: faz cache apenas de assets estáticos (`js`, `css`, `html`, ícones, fontes Google), tiles Carto (`carto-tiles-cache`, 14 dias) e do catálogo estático `perguntas_rtrs` (`NetworkFirst`). **Nunca** cacheia tabelas operacionais dinâmicas no SW (evitando dados obsoletos).
- **Dexie / IndexedDB (`MSSustentavelLocalDB` v4)**: controla integralmente as 9 tabelas locais (`outbox_mutations`, `outbox_files`, `sync_journal`, `cached_perguntas`, `cached_auditorias`, `cached_respostas`, `cached_pendencias`, `read_cache`, `app_metadata`).

### 4.2. Fluxo de Gravação, Exclusão de Evidências e Sincronização (`syncEngine.ts`)

```mermaid
sequenceDiagram
    participant T as Técnico (QuestionarioRTRS)
    participant DB as Dexie (IndexedDB)
    participant SE as syncEngine (2PC)
    participant ST as Supabase Storage
    participant PG as Supabase PostgreSQL

    T->>DB: Salva resposta ou anexo (recordAuditChange / bulkRecordAuditChanges)
    DB-->>T: UI atualizada em 0ms + notifyOutboxChange (debounce 80ms)
    alt Online ou ao recuperar conexão
        SE->>DB: Lê itens pendentes de sync_journal + outbox_files + outbox_mutations
        opt Possui arquivo blob pendente
            SE->>ST: Upload (evidencias -> fallback documentos-e-midias)
            ST-->>SE: publicUrl
        end
        SE->>DB: Verifica se não houve exclusão concorrente (tombstone / is_explicit_delete)
        SE->>PG: Upsert em respostas_auditoria / pendencias / auditorias
        PG-->>SE: Sucesso
        SE->>DB: Remove item do journal e atualiza cached_respostas
        SE-->>T: Dispara evento ms:sync-complete
    end
```

### 4.3. Proteções Críticas Implementadas
- **Anti-Ressurreição de Evidências Excluídas**: `removeEvidenceLocally()` e `removeSingleEvidenceLocally()` removem blobs tanto por caminho com `/` quanto com `_`, gravam `is_explicit_delete = true` / `removed_urls` no `sync_journal`, marcam tombstone em memória no `QuestionarioRTRS` e o `syncEngine` verifica exclusão concorrente antes de fazer upsert no PostgreSQL.
- **Múltiplos Anexos & Limite de 10 MB (`413 EntityTooLarge`)**: cada critério RTRS suporta até **5 anexos** (`evidencias JSONB`). O frontend valida o teto global de **10 MB** configurado no Supabase Storage antes de enfileirar arquivos grandes (exibindo alerta claro ao usuário) e o `syncEngine` isola erros `413` sem cair em fallback falso de `[Sessão Expirada]` nem loop de reenvio.
- **Reconciliação Segura de Cache & Zero Layout Shift no Reload**: `reconcileCachedAuditorias` remove do Dexie fazendas/auditorias excluídas no servidor preservando 100% dos itens pendentes na outbox/journal; `AuthContext` hidrata sessão/role em 0ms sem tela branca no `F5`; `DashboardTecnico` + `MapView` usam cache por usuário e assinatura estável de bounds para evitar saltos de zoom e reordenação dupla de cards.
- **Submissão em Lote Otimizada**: ao concluir os 115 critérios, `QuestionarioRTRS.handleSubmit()` executa `bulkRecordAuditChanges` + `Promise.all` de lotes no Supabase (`respostas_auditoria` e `pendencias`), evitando tempestades de eventos (`ms:outbox-changed` com debounce de `80ms`).
- **Auto-Recuperação de Imagens & Central Documental Unificada**: `evidenceService.ts` (`resolveEvidenceUrlAsync`) tenta recuperar URLs expiradas ou locais sem ressuscitar evidências deletadas, enquanto `documentsService.ts` unifica a visão documental entre Técnico, Gestor e Produtor com lightbox padronizado (`EvidencePreviewModal.tsx`).

---

## 5. Engine de Relatório Oficial RTRS em PDF

Localizada em `frontend/src/lib/pdf/`, gera relatórios executivos diretamente no cliente (funciona online e com cache offline):
- [`auditReportData.ts`](../frontend/src/lib/pdf/auditReportData.ts): consolida dados da propriedade, produtor, técnico, pendências e os 115 critérios via `consolidateAuditCriterios()` (garantindo score idêntico ao da tela).
- [`auditPdfRenderer.ts`](../frontend/src/lib/pdf/auditPdfRenderer.ts): renderiza capa/cabeçalho institucional APROSOJA-MS, KPIs de conformidade, matriz de prazos (15d / 60d / 120d), breakdown pelos 5 Princípios, tabela de não conformidades, evidências fotográficas e bloco formal de assinaturas.
- [`imageLoader.ts`](../frontend/src/lib/pdf/imageLoader.ts): converte imagens remotas/locais para DataURL compatível com `jsPDF`.
- [`pdfDelivery.ts`](../frontend/src/lib/pdf/pdfDelivery.ts): gerencia download seguro em desktop e mobile (Safari/iOS e Android).

---

## 6. Inventário Completo da Estrutura de Pastas e Arquivos (`frontend/src/`)

### 6.1. Páginas (`frontend/src/pages/`)
| Diretório / Arquivo | Papel |
| :--- | :--- |
| `pages/public/LandingPage.tsx` | Página inicial pública institucional com formulário de interesse |
| `pages/public/TermosUso.tsx` | Termos de Uso da plataforma |
| `pages/public/PoliticaPrivacidade.tsx` | Política de Privacidade (LGPD) |
| `pages/Login.tsx` | Login institucional (`#1B7547`, pré-preenchimento `?email=`, validação de conta ativa) |
| `pages/auth/Register.tsx` | Autocadastro de Produtor Rural com dados opcionais da fazenda |
| `pages/auth/ForgotPassword.tsx` | Solicitação de recuperação de senha com verificação via `check_recovery_eligibility` |
| `pages/auth/ResetPassword.tsx` | Redefinição segura de senha após clique no link de e-mail |
| `pages/Unauthorized.tsx` | Tela de acesso negado por perfil |
| `pages/profile/ProfileSettings.tsx` | Edição de dados pessoais e troca de senha (todos os perfis) |
| `pages/produtor/DashboardProdutor.tsx` | Portal do Produtor (Mapa/Fazendas, Pendências + IA, Documentação) |
| `pages/tecnico/DashboardTecnico.tsx` | Portal do Técnico (Mapa Colaborativo, Auditorias Offline-First, Documentação) |
| `pages/gestor/DashboardGestor.tsx` | Visão Geral do Gestor (KPIs, Briefing IA, Triagem e Deliberações) |
| `pages/gestor/GestorPropriedades.tsx` | Gestão Fundiária (CRUD fazendas, vínculo produtor/técnico, etapa e pendências) |
| `pages/gestor/GestorAuditorias.tsx` | Funil de Auditorias nas 3 etapas e Deliberação Executiva |
| `pages/gestor/GestorDocumentos.tsx` | Central de Documentação do Gestor (wrapper sobre `DocumentsExplorer`) |
| `pages/gestor/GestorMapa.tsx` | Mapa Estadual e cruzamento geoespacial |
| `pages/gestor/GestorUsuarios.tsx` | Controle de Técnicos e Produtores + link de redefinição de senha |
| `pages/gestor/GestorQuestionarios.tsx` | Editor da Matriz RTRS (115 critérios) com Drag & Drop |

### 6.2. Componentes Compartilhados (`frontend/src/components/`)
| Pasta | Arquivos Principais | Responsabilidade |
| :--- | :--- | :--- |
| `components/auditoria/` | `AuditWorkspaceShell.tsx`, `AuditUnifiedInspectionModal.tsx`, `AuditReadOnlyCriteriosList.tsx`, `AuditFichaSummaryView.tsx`, `QuestionarioRTRS.tsx`, `PanoramaScoreRTRS.tsx`, `RevisaoAuditoria.tsx`, `AuditDetailModal.tsx`, `OnboardingQuestionarioModal.tsx`, `ProducerOnboardingSummary.tsx` | Central única de vistoria, panorama, ficha cadastral, diagnóstico do associado e deliberação executiva |
| `components/documentos/` | `DocumentsExplorer.tsx` | Repositório unificado de documentos (`Auto`, `Cards`, `Tabela`, `Princípios`) com upload, exclusão e status offline |
| `components/pendencias/` | `PendenciasManagerModal.tsx` | Gestão unificada de pendências (Gestor e Técnico) + `PendenciaStatusBadge` compartilhado com Produtor |
| `components/layout/` | `PublicLayout.tsx`, `BaseLayout.tsx`, `GestorLayout.tsx` | Estruturas de navegação pública, intranet (com nome/perfil do usuário) e menu lateral do Gestor |
| `components/map/` | `MapView.tsx`, `LocationFinderModal.tsx` | Renderização MapLibre GL e seletor interativo de coordenadas/município |
| `components/form/` | `PropertyCodeInput.tsx`, `ProducerInput.tsx`, `CityInput.tsx` | Inputs especializados para CAR/SIGEF/KML, busca de produtor e municípios de MS |
| `components/security/` | `ProtectedRoute.tsx` | Guarda de rota por autenticação e `allowedRoles` |
| `components/ui/` | `EvidencePreviewModal.tsx`, `PageHeader.tsx`, `Modal.tsx`, `ModalErrorBoundary.tsx`, `ConfirmAction.tsx`, `ConfirmDelete.tsx`, `ExportarPdfButton.tsx`, `AIInsightsPanel.tsx`, `SyncStatusBar.tsx`, `NetworkStatusIndicator.tsx`, `OfflineBanner.tsx`, `Skeleton.tsx` | Design System base, visualizador único de foto/PDF, cabeçalho institucional e indicadores de rede/sync |

### 6.3. Contextos, Serviços, Utilitários e Dados
| Pasta | Arquivos | Papel |
| :--- | :--- | :--- |
| `context/` | `AuthContext.tsx`, `SyncContext.tsx`, `NetworkContext.tsx`, `ToastContext.tsx` | Sessão Auth/role, estado da fila offline, conectividade e toasts globais |
| `services/` | `syncEngine.ts`, `precacheService.ts`, `aiService.ts` | Motor de sincronização 2PC, pré-cache do modo campo e integração Gemini IA |
| `lib/` | `supabase.ts`, `offlineDb.ts`, `rtrsScoreUtils.ts`, `evidenceService.ts`, `pendenciaService.ts`, `etapaUtils.ts`, `geoUtils.ts`, `dateUtils.ts`, `pdf/*` | Cliente Supabase, schema Dexie v4, cálculo canônico RTRS, mídia, etapas, municípios e PDF |
| `constants/` & `data/` & `config/` | `rtrsMapping.ts`, `rtrs_questions.json`, `default_auditorias.json`, `site_content.json` | Normalização de UUIDs RTRS, catálogo oficial dos 115 critérios e textos institucionais |
| `hooks/` & `types/` | `useNetworkStatus.ts`, `database.ts` | Hook de rede e tipagens TypeScript do banco |
