# MS Sustentável — Plataforma de Certificação RTRS (APROSOJA/MS)

Bem-vindo ao repositório central do **Programa MS Sustentável**, desenvolvido para a **APROSOJA/MS** com o objetivo de digitalizar, acompanhar, auditar e certificar propriedades rurais de Mato Grosso do Sul sob os **115 critérios oficiais da RTRS (Round Table on Responsible Soy)**.

A plataforma opera em produção com arquitetura **SPA + PWA Offline-First**, sincronização resiliente via **IndexedDB (Dexie)**, inteligência geoespacial **PostGIS + MapLibre GL**, geração de relatórios oficiais em **PDF**, inteligência artificial generativa (**Google Gemini**) e backend gerenciado no **Supabase Cloud**, com publicação contínua via **GitHub → Vercel**.

---

## 📚 Documentação Oficial do Projeto

Toda a arquitetura, modelagem real do banco Supabase Cloud, políticas de segurança RLS, operação local e o guia passo a passo de deploy estão consolidados na pasta [`contexto/`](./contexto/). Leia na ordem abaixo:

1. 🎯 [01. Visão de Negócio, Matriz RTRS e Perfis (Produtor, Técnico e Gestor)](./contexto/01_visao_negocio_e_perfis.md)
2. 🚀 [02. Arquitetura Frontend, Motor Offline/PWA e Inventário de Arquivos](./contexto/02_arquitetura_e_tecnologias.md)
3. 🗺️ [03. Base de Dados Supabase Cloud, PostGIS, Storage e Dexie Offline](./contexto/03_modelagem_de_dados_e_postgis.md)
4. 🔒 [04. Segurança, Autenticação, Recuperação de Senha e Guardas RLS](./contexto/04_seguranca_e_rls.md)
5. ⚙️ [05. Manual Operacional, Migrations, Edge Functions e Testes](./contexto/05_manual_operacional_e_testes.md)
6. 🌐 [06. Guia Minucioso de Deploy: Git → GitHub → Vercel → Supabase Cloud](./contexto/06_deploy_github_vercel_e_supabase.md)

### Documentos Complementares na Raiz
- 🧠 [CONTEXTO_COMPLETO_SISTEMA_E_HISTORICO.md](./CONTEXTO_COMPLETO_SISTEMA_E_HISTORICO.md) — Dossiê executivo/técnico consolidado e histórico cronológico de evoluções (ideal para onboarding rápido de desenvolvedores e agentes de IA).
- 🎨 [manual_da_marca_ms_sustentavel.md](./manual_da_marca_ms_sustentavel.md) — Identidade visual oficial (paleta institucional `#1B7547` / `#C59B27`, tipografia e diretrizes de marca).

---

## ⚡ Quick Start (Desenvolvimento Local)

> **Pré-requisitos:** Node.js `20+`, npm e variáveis de ambiente configuradas em `frontend/.env.local` (nunca versionadas no Git).

```bash
# 1. Instalar dependências do frontend
cd frontend
npm install

# 2. Subir o servidor de desenvolvimento Vite (porta 5173)
npm run dev

# 3. Validar tipagem TypeScript e gerar build de produção (dist/)
npm run build
```

No Windows, também estão disponíveis na raiz os scripts auxiliares:
- `1_instalar_dependencias.bat`
- `2_iniciar_banco.bat` *(opcional, caso utilize Supabase local via Docker Desktop)*
- `3_iniciar_site.bat`
- `4_compactar_projeto.bat`

---

## 🏗️ Resumo da Stack em Produção

| Camada | Tecnologias Principais |
| :--- | :--- |
| **Frontend (SPA/PWA)** | React 19, TypeScript 6, Vite 8, Tailwind CSS 4, React Router DOM 7, `vite-plugin-pwa` (Workbox) |
| **Offline-First (Campo)** | Dexie 4 (IndexedDB — 9 stores locais), `syncEngine` (2PC / journal atômico), `precacheService` |
| **Mapas & GIS** | MapLibre GL 5, `react-map-gl` 8, Carto Basemaps, `shapefile`, `JSZip`, PostGIS 3.3.7 (SRID 4326) |
| **Relatórios & IA** | `jsPDF` 4 + `jspdf-autotable` 5 (Relatório Oficial RTRS), Google Gemini (`@google/generative-ai`) |
| **Backend & Banco** | Supabase Cloud (PostgreSQL + PostGIS, Auth JWT, Storage, Realtime, Edge Functions Deno) |
| **Versionamento & Deploy** | GitHub (`edduardoamorim/MS_SUS_APROSOJA`, branch `main`) → Vercel (`Root Directory: frontend`) |

---
*APROSOJA/MS — Programa MS Sustentável*
