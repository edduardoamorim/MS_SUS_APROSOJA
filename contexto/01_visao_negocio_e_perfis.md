# 01. Visão de Negócio, Matriz RTRS e Perfis

## 1. Propósito do Programa MS Sustentável

O **Programa MS Sustentável**, conduzido pela **APROSOJA/MS**, foi desenvolvido para digitalizar, estruturar, auditar e certificar propriedades rurais de Mato Grosso do Sul sob os critérios oficiais da **RTRS (Round Table on Responsible Soy)** e padrões socioambientais correlatos.

O sistema substitui planilhas dispersas e formulários em papel por uma plataforma única que integra:
- **Gestão geoespacial** das propriedades rurais (CAR/SICAR, SIGEF/INCRA, KML e geolocalização interativa).
- **Aplicação em campo (inclusive offline)** da matriz oficial de **115 indicadores RTRS**.
- **Fluxo formal de governança** em 3 etapas com deliberação executiva do Gestor.
- **Gestão bidirecional de pendências** entre Produtor, Técnico e Gestor.
- **Relatório oficial em PDF** com panorama executivo, matriz de prazos e espaço para assinaturas.

---

## 2. Matriz Oficial RTRS (115 Indicadores)

A plataforma utiliza o catálogo canônico de **115 critérios oficiais RTRS** compilados em [`frontend/src/data/rtrs_questions.json`](../frontend/src/data/rtrs_questions.json) (derivado de `base_doc_RTRS/Certificação RTRS.xlsx`) e sincronizados na tabela `public.perguntas_rtrs`.

| Princípio RTRS | Tema Central | Quantidade de Indicadores |
| :--- | :--- | :---: |
| **Princípio 1** | Cumprimento da Legislação e Boas Práticas Empresariais | 7 |
| **Princípio 2** | Condições Trabalhistas e Relações de Trabalho | 34 |
| **Princípio 3** | Relações Comunitárias e Sociais | 10 |
| **Princípio 4** | Responsabilidade Ambiental e Biodiversidade | 23 |
| **Princípio 5** | Boas Práticas Agrícolas e Produção | 41 |
| **Total Oficial** | **5 Princípios RTRS** | **115** |

### Regra Canônica de Cálculo do Score (`frontend/src/lib/rtrsScoreUtils.ts`)
Para garantir **100% de paridade numérica** entre Produtor, Técnico, Gestor e Relatório PDF, todo cálculo de conformidade passa exclusivamente por `consolidateAuditCriterios()` e `computeScoresByAuditMap()`:
- Cada indicador pode assumir os estados: **Conforme** (`conforme = true`), **Não Conforme** (`conforme = false`), **Não se Aplica — N/A** (`nao_se_aplica = true`) ou **Não Avaliado**.
- **Base aplicável**: `aplicáveis = conformes + não conformes` (itens marcados como `N/A` não penalizam nem inflam o denominador).
- **Score (%)**: `round((conformes / aplicáveis) * 100)`. Se todos os 115 itens forem avaliados como `N/A`, o score é `100%`.
- **Ponderação / Matriz de Prazos de Adequação**:
  - **Prazo Imediato (`15 dias`)**: pontos impeditivos / urgentes.
  - **Curto Prazo (`60 dias`)**: adequações técnicas prioritárias.
  - **Médio Prazo (`120 dias`)**: melhoria contínua.

---

## 3. Perfis de Usuário (RBAC) e Jornadas

O controle de acesso opera em duas camadas: roteamento protegido no frontend (`ProtectedRoute`) e **guardas RLS `RESTRICTIVE` no banco PostgreSQL** (`get_my_role()` e `is_active_user()`).

### 3.1. Produtor Rural (`produtor`) — Rota `/app/produtor`
- **Acesso & Onboarding:**
  - Autocadastro público em `/cadastro` ou convite/cadastro via Gestor/Técnico.
  - No primeiro acesso, responde ao **Diagnóstico Inicial do Associado** (`OnboardingQuestionarioModal`), salvo em `perfis.onboarding_respostas` e `perfis.onboarding_alertas`, visível posteriormente para Técnicos e Gestores na aba *Ficha & Diagnóstico*.
- **Aba 1 — Minha Fazenda & Mapa:**
  - Visualiza suas propriedades no mapa interativo (`MapView`), cadastra novas fazendas via código **CAR/SIGEF/KML** (`PropertyCodeInput`) ou seleção direta por mapa/GPS (`LocationFinderModal`).
  - Realiza a **Autoavaliação RTRS** (`QuestionarioRTRS` em modo `autoavaliacao`). Assim que uma vistoria técnica oficial é iniciada/atribuída, a edição do questionário pelo produtor é **bloqueada automaticamente**, mantendo o modo acompanhamento via **Central Unificada** (`AuditUnifiedInspectionModal`).
  - Exporta o **Relatório Oficial RTRS em PDF** (`ExportarPdfButton`).
- **Aba 2 — Pendências & Adequação (com IA Integrada):**
  - Filtra pendências por fazenda, status (`Pendente`, `Em Análise`, `Resolvida`), Princípio RTRS e busca textual.
  - Envia justificativa e comprovante (foto ou PDF) para regularização, mudando o status para `Em Análise`.
  - Conta com **IA Generativa (Gemini)** em dois níveis: orientação passo a passo por pendência individual (Nível 1) e Plano de Ação Geral da fazenda (Nível 2).
- **Aba 3 — Documentação Vigente:**
  - Utiliza o componente unificado `DocumentsExplorer` (com visualização `Princípios`, `Auto`, `Cards` e `Tabela`), podendo arquivar documentos gerais (`CAR`, `LAU`, `EPI`, `Contrato`, `Outros`) e consultar evidências vigentes das auditorias.
- **Isolamento RLS:** Visualiza e opera **exclusivamente** sobre propriedades, auditorias, respostas, pendências e documentos vinculados ao seu `produtor_id`.

### 3.2. Técnico de Campo / Analista (`tecnico`) — Rota `/app/tecnico`
- **Aba 1 — Mapa Colaborativo:**
  - Visualiza todas as fazendas do programa com legenda de cores por técnico responsável, status e filtros rápidos.
  - Pode cadastrar novas prospecções completas (Produtor novo ou existente + 1 ou mais fazendas + agendamento automático) usando a RPC transacional `cadastrar_prospeccao_completa`.
- **Aba 2 — Auditorias & Vistorias In Loco (Modo Campo Offline-First):**
  - Pode acionar **Preparar Modo Campo** (`prepareFieldModeData`), armazenando em cache local (Dexie/IndexedDB) os 115 critérios RTRS, auditorias, respostas e pendências para operar sem internet na fazenda.
  - Preenche o checklist oficial RTRS na **Central Unificada** (`QuestionarioRTRS` + `AuditWorkspaceShell`), com salvamento instantâneo no journal local, anexo de fotos/PDFs (com compressão/tombstone anti-ressurreição ao excluir) e submissão em lote otimizada para o Gestor (`Aguardando Aprovação`).
  - Gerencia pendências pelo modal unificado `PendenciasManagerModal` (criar exigência, resolver in loco, aprovar regularização do produtor ou rejeitar com motivo obrigatório — sincronizando automaticamente o critério correspondente no questionário via `pendenciaService.ts`).
- **Aba 3 — Documentação & Evidências:**
  - Utiliza o `DocumentsExplorer` exibindo selos em tempo real de sincronização offline (`Sincronizado`, `Pendente no Aparelho`, `Falha no envio` com botão de reenvio imediato).

### 3.3. Gestor Estadual (`gestor`) — Rota `/app/gestor/*`
Opera dentro do `GestorLayout` (menu lateral fixo) com **7 módulos oficiais**:

| Módulo | Rota | Principais Responsabilidades |
| :--- | :--- | :--- |
| **1. Visão Geral** | `/app/gestor` | KPIs executivos, Briefing Executivo gerado por IA (Gemini), alertas de triagem (*Fazendas sem técnico*, *Pendências em análise*, *Vistorias aguardando deliberação*) e acesso rápido à Deliberação. |
| **2. Propriedades** | `/app/gestor/propriedades` | CRUD de fazendas (CAR/SIGEF/KML), vínculo com produtor, atribuição de técnico, alteração de etapa, triagem por filtros rápidos e gestão de pendências (`PendenciasManagerModal`). |
| **3. Auditorias & Etapas** | `/app/gestor/auditorias` | Gestão do funil nas 3 etapas (`Prospecção`, `Auditoria Prévia`, `Auditoria Oficial`), agendamento, consulta de Panorama e **Deliberação Executiva RTRS** (`AuditUnifiedInspectionModal`). |
| **4. Documentação & Evidências** | `/app/gestor/documentos` | Repositório consolidado de todas as fazendas (`DocumentsExplorer`) com upload administrativo, exclusão de documentos gerais e visualização unificada (`EvidencePreviewModal`). |
| **5. Mapa e Cruzamento** | `/app/gestor/mapa` | Mapa geoespacial estadual (MapLibre GL) com filtros por município, técnico, etapa, status e busca, abrindo o Panorama direto pelo polígono da fazenda. |
| **6. Usuários** | `/app/gestor/usuarios` | Gestão de Técnicos e Produtores (criação reconciliada via `reconciliar_perfil_produtor`, edição, ativação/inativação e geração segura de link de redefinição de senha via Edge Function `send-reset-password`). |
| **7. Matriz RTRS** | `/app/gestor/questionario` | Manutenção do catálogo oficial de critérios RTRS por Princípio, ativação/desativação, edição de orientações/Interpretação Nacional Brasil e reordenação via Drag & Drop. |

### 3.4. Páginas Públicas e Perfil Compartilhado
- **Público (`PublicLayout`):** Landing Page Institucional (`/`), Termos de Uso (`/termos`), Política de Privacidade (`/privacidade`), Login (`/login`), Autocadastro (`/cadastro`), Recuperação de Senha (`/esqueci-a-senha`) e Redefinição de Senha (`/redefinir-senha`).
- **Perfil (`/app/perfil`):** Disponível para todos os perfis autenticados (`ProfileSettings`), permitindo atualizar nome, telefone/WhatsApp, município/região e senha com validação de complexidade.

---

## 4. Ciclo de Certificação (3 Etapas e Deliberação Executiva)

```mermaid
flowchart LR
    A["Captação / Cadastro\n(Landing, /cadastro ou Prospecção)"] --> B["Etapa 1: Prospecção\n(Autoavaliação / 1ª Vistoria)"]
    B --> C{"Submissão Técnica\n(115/115 Critérios)"}
    C --> D["Aguardando Aprovação\n(Deliberação do Gestor)"]
    D -->|"Reprovar / Solicitar Ajustes"| E["Visita de Campo\n(Pendência [AJUSTE GESTOR] criada)"]
    E --> C
    D -->|"Aprovar p/ 2ª Etapa"| F["Etapa 2: Auditoria Prévia\n(Adequação & Pendências)"]
    F --> G{"Nova Submissão\nTécnica"}
    G --> H["Deliberação do Gestor\n(2ª Etapa)"]
    H -->|"Aprovar p/ 3ª Etapa"| I["Etapa 3: Auditoria Oficial\n(Verificação Final)"]
    I --> J{"Submissão Final"}
    J --> K["Deliberação Final\n(Homologação)"]
    D -->|"Homologar Certificação Direto"| L["Certificada RTRS"]
    H -->|"Homologar Certificação Direto"| L
    K -->|"Emitir Certificado RTRS"| L
```

### Estados Operacionais de uma Auditoria (`auditorias.status`)

```mermaid
stateDiagram-v2
    [*] --> Autoavaliacao: "Produtor cria fazenda"
    Autoavaliacao --> EmAndamento: "Técnico atribuído"
    [*] --> EmAndamento: "Gestor/Técnico agenda"
    EmAndamento --> AguardandoAprovacao: "Técnico submete 115/115"
    VisitaDeCampo --> AguardandoAprovacao: "Técnico reenvia após ajustes"
    AguardandoAprovacao --> VisitaDeCampo: "Gestor reprova ou avança etapa"
    AguardandoAprovacao --> Certificada: "Gestor homologa certificação"
    Certificada --> [*]
```

---

## 5. Padronização da Interface Única entre Perfis

Para evitar divergências visuais e de regra de negócio, as três telas centrais da plataforma utilizam **componentes únicos compartilhados**:
1. **Central da Fazenda / Auditoria RTRS**: `AuditWorkspaceShell` (cabeçalho `#1B7547`, 1 botão `Exportar PDF` e 3 abas padronizadas: *Panorama & Score*, *Critérios RTRS* e *Ficha & Diagnóstico*) compartilhado entre `QuestionarioRTRS` (edição) e `AuditUnifiedInspectionModal` (inspeção e deliberação).
2. **Repositório de Documentos**: `DocumentsExplorer` compartilhado entre Gestor, Técnico e Produtor com modos `Auto`, `Cards`, `Tabela` e `Princípios`.
3. **Gestão de Pendências & Mídia**: `PendenciasManagerModal` (com `PendenciaStatusBadge`) e `EvidencePreviewModal` (imagens com auto-recuperação offline + visualizador embutido de PDF).
