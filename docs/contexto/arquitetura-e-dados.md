# Arquitetura e dados

## 1. Visão geral

| Peça | O que é |
|---|---|
| Frontend | React 18, fonte em `app/src/`, compilado com **esbuild** (`app/build.mjs`) num único `public/app.js` (IIFE, minificado, todas as libs embutidas) |
| Bibliotecas | react, react-dom, recharts, papaparse, xlsx |
| Hospedagem | Netlify, publica `public/` a cada commit em `main`; **não compila nada** (o `netlify.toml` anula o build) |
| Repositório | `thcruz92-eng/leilao-overnight`, branch `main` |
| Base histórica | `public/base_b3.json` (+ `base_b3.csv`), gerada do COTAHIST por GitHub Actions |
| Cotação ao vivo | `netlify/functions/cotacao.js` → Yahoo Finance |
| Dados do usuário | `netlify/functions/dados.mjs` + Netlify Blobs (nuvem compartilhada), com espelho em localStorage |
| Balanços (Swing) | dados abertos da CVM → `public/fundamentos.json` |
| Calendário de resultados | `dados/resultados_pesquisa.json` + Yahoo → `public/resultados.json` |
| Plano Netlify | Personal (US$ 9/mês, 1.000 créditos/mês), dividido com outros projetos; deploy de produção ≈ 15 créditos |
| Fontes de letra | Inter e JetBrains Mono servidas em `public/fonts/` |
| PWA | ícones e `public/manifest.webmanifest` (atalho instalável no tablet) |

URL do site no Netlify: **não registrada** em nenhuma conversa. Perguntar ao Thiago se precisar.

O app lê a base direto de `https://raw.githubusercontent.com/thcruz92-eng/leilao-overnight/main/public/base_b3.json` (com `/base_b3.json` como reserva). Assim o commit diário da coleta não precisa republicar o site.

## 2. Build

- `cd app && npm ci && npm run build` → `../public/app.js`. `npm run dev` recompila a cada alteração.
- `jsx: "automatic"` é obrigatório (o transform clássico falha). `loader: { ".js": "jsx" }`.
- `__PUBLICADO_EM__` = data/hora do build em Brasília, mostrada no cabeçalho (substituiu o antigo `__BUILD__`/número de versão).
- Histórico: Vite 5 até ~v13/v14; esbuild de um arquivo `App-vNN-fonte.jsx` até a v36; em out/2026 o fonte foi **reconstruído a partir do `app.js` compilado** e dividido em módulos (o fonte original não estava no repo). O fonte original da v36 está em `historico/App-v36-fonte.jsx` para consulta.
- Tamanho do bundle: ~1,0 MB na v16; 1,35 MB na v34; ~1,4 MB em out/2026.

## 3. Pipeline de dados (GitHub Actions)

| Workflow | Script | Quando (Brasília) | Grava |
|---|---|---|---|
| `coleta-diaria.yml` | `coleta_cotahist.py` | 22h, 01h, 08h, 13h, **todo dia** | `public/base_b3.json`, `public/base_b3.csv` |
| `fundamentos-cvm.yml` | `coleta_cvm.py --de 2020` + `resumo_fundamentos.py` | terça e sexta 06h17 | `dados/cvm/fundamentos.json`, `public/fundamentos.json` |
| `resultados.yml` | `coleta_resultados.py` | dias úteis 06h41 e 16h41 | `public/resultados.json` |

- `actions/checkout@v5` (de propósito, não v6: preserva o tratamento de credencial usado no push) e `actions/setup-python@v6`.
- **Pipeline do COTAHIST (v2, set/2026):** roda as janelas **todos os dias da semana**; o modo `--verificar` decide passa/falha pelas **horas decorridas desde a publicação esperada**, não pela hora do relógio; distingue 404 silencioso (B3 ainda não publicou) de erro de rede; não commita quando nada mudou; lista de feriados única; 3 tentativas com backoff por data; valida que o pregão esperado chegou.
- A B3 publica o COTAHIST do dia por volta das 22h, às vezes depois da meia-noite. Limiar "base atrasada" padronizado em 23h no app, no workflow e no script.
- Commits de dados levam `[skip ci]` (base) ou `[skip netlify]` (CVM, resultados). O `netlify.toml` tem `ignore` que cancela deploy quando só mudaram `public/base_b3.json`/`.csv`.
- A API do GitHub (histórico do Actions, disparar workflow) exige o header `Accept: application/vnd.github+json`.
- Formato de `base_b3.json`: `{ campos, dados: { TICKER: [[iso, abertura, maxima, minima, fechamento, volume, quantidade], ...] }, gerado_em, ultimo_pregao, total_ativos, total_registros }`. ~13 MB; ~350 ativos; histórico desde 02/01/2023.

**Histórico de falhas (para não repetir)**

| Quando | Sintoma | Causa | Correção |
|---|---|---|---|
| ago/2026 | base parava um pregão antes | cron às 20h, antes da publicação | cron depois da publicação + rede de segurança de manhã; lookback 10 dias úteis |
| 03/09/2026 | pregão faltando sem aviso | sucesso era `ok >= 1`: qualquer dia já baixado deixava verde | valida o pregão esperado; retry por data; calendário de feriados |
| 04/09/2026 | pregão faltou dois dias | 404 à 00h08 de sábado e retentativas só em dias úteis | pipeline v2 (acima) |

## 4. Cotação ao vivo (Yahoo Finance)

- Endpoint v7 exige **cookie + crumb** (cookie de `fc.yahoo.com`, crumb do endpoint v1). `v8/finance/chart` é a reserva: sem autenticação, mais lento e limitado.
- Dentro do pregão (dias úteis 10h–18h): busca o Yahoo para o dia em andamento.
- **Fora do pregão (desde 14/10/2026):** sincroniza o COTAHIST, busca o Yahoo, descobre a data do último pregão (a que a maioria dos papéis traz) e, **se o COTAHIST ainda não cobre esse pregão**, grava o fechamento do Yahoo como provisório só para essa data. Se já cobre, não toca em nada.
- `mesclarNaBase` tem trava `somenteTs`: o Yahoo às vezes devolve o pregão anterior para papel que ainda não negociou; sem a trava sobrescreveria COTAHIST bom. A abertura do Yahoo só entra no item do pregão certo (14/10/2026).
- O Yahoo entrega quantidade, não financeiro: a função estima o volume pelo preço típico. Não traz VWAP.
- brapi.dev (pago) recusado; Profit descartado (só Windows, exporta ~411 candles).

## 5. Persistência e sincronização (desde a v30)

- Interface `window.storage` (get/set/delete/list) implementada em `app/src/nuvem.js`; o que é do usuário vai para `/.netlify/functions/dados` (Netlify Blobs).
- Ambiente **único compartilhado, sem login**: quem abre o link vê e altera os mesmos dados (decisão de set/2026). Os dados lançados no PC são os mais importantes de preservar.
- Gravação condicional por **etag**; em conflito, combinação em **3 vias** (base × local × nuvem) por tipo de chave: lista (por `id`), conjunto, mapa (campo a campo) ou valor único.
- Sem internet: a alteração fica pendente e sobe depois. Primeira conexão do aparelho: backup integral em `ovr3bkp:antes-nuvem`.
- Indicador ☁ no cabeçalho: "Baixar backup", "Restaurar backup…", "Verificar agora". Checagem ao voltar para a aba e a cada 3 minutos.

**Chaves (`ovr3:`)**

| Chave | Tipo | Conteúdo |
|---|---|---|
| `ovr3:acomp_itens` | lista | itens de ★ acompanhar (entradas reais e simulações) |
| `ovr3:acomp_grupos` | lista | grupos do RESULTADOS |
| `ovr3:bmidx` / `ovr3:bm:*` | lista / valor | benchmarks importados |
| `ovr3:mm_quadros` | lista | quadros do MÊS A MÊS |
| `ovr3:marcados` | conjunto | papéis marcados (★) |
| `ovr3:excluidos` | conjunto | papéis riscados (✕) |
| `ovr3:estr_operar` | conjunto | estratégias que ele segue no OPERAR |
| `ovr3:ocultos` | conjunto | séries escondidas nos gráficos |
| `ovr3:lotes` | mapa | lote por ticker |
| `ovr3:config` | mapa | taxa, termômetro, papéis por estratégia, janela |
| `ovr3:cesta_vigencias` | lista | vigências da cesta do Overnight padrão (out/2026) |
| `ovr3:cesta_padrao` | valor | cesta atual `[{ativo, valor}]` (compatibilidade) |
| `ovr3:carteira` | valor | carteira do mês a mês |
| `ovr3:vol_min` | valor | piso de liquidez |
| `ovr3:encadear` | valor | liga/desliga emenda de tickers |
| `ovr3:resultados_manuais` | — | correções manuais do calendário de resultados |
| `ovr3:tipos_ir`, `ovr3:ir_ajustes` | mapa | resto do relatório de IR (retirado) |
| `ovr3:g:<letra>` | só local | cache da base por inicial do ticker |
| `ovr3:acomp_abertos`, `ovr3:col*` | só local | nós abertos do RESULTADOS, ordem de colunas |

Controle: `ovr3sync:etags`, `ovr3sync:pend`, `ovr3sync:migrado`, `ovr3sync:conflitos`, `ovr3sync:ultima`.

## 6. Camada de dados: filtros e regras de cálculo

- **Overnight:** `over(D+1) = abertura(D+1) / fechamento(D) − 1 − taxa`, em `serieDoAtivo` em `dados.js` (série normal e emendada).
- **Detector de furo (v17):** o calendário do mercado é a união das datas de todos os ativos. Se o pregão anterior existe no calendário mas falta no ativo, o overnight não é calculado (`null`, marcado `furo`). ~0,11% dos pares.
- **Filtro de evento societário (v18):** `LIMITE_SALTO = 0,20` — noite com |gap| > 20% sai da conta, nos dois sentidos. `LIMITE_SALTO_ABERTURA = 0,12` — entre 12% e 20% sai só quando o **nível** de preço se desloca junto (mediana dos 5 pregões antes × 5 depois, tolerância 15%). Fica em `montarDataset`; a aba Base mostra a auditoria das noites descartadas (~137 em set/2026).
  - Caso que motivou: **MGLU3, grupamento 1:10 em 27/05/2024** — um dia valia +357,87% e levava o acumulado de ~137% para 952%.
  - Não há como separar grupamento de queda real pela assinatura (AMER3 em 12/01/2023, −77% pela fraude, parece um desdobramento 1:4). Por isso é uma regra só.
  - Calibração: percentil 99,95 dos gaps = 15,7%; acima de 20% sobram 0,037% dos casos.
- **Emenda de tickers (`TICKERS_ANTIGOS`):** papel que trocou de código com preço contínuo é emendado; o antecessor sai do universo. Vale na cesta, nos grupos e no motor.

| Sucessor | Antecessor | Desde |
|---|---|---|
| EMBJ3 | EMBR3 | v17 |
| BRAV3 | RRRP3 | v17 |
| AZZA3 | ARZZ3 | v28 |
| MBRF3 | MRFG3 | v28 |
| BHIA3 | VIIA3 | v28 |
| AXIA3 | ELET3 | v35 |
| AXIA6 | ELET6 | v35 |
| MOTV3 | CCRO3 | v35 |
| NATU3 | NTCO3 | v35 |
| ISAE4 | TRPL4 | v35 |
| ALOS3 | ALSO3 | v35 |

  Ficam fora de propósito: SOMA3 e BRFS3 (fusão por relação de troca — emendar inventaria gap de centenas de %) e AXIA7 (outra classe).
- **Fora do universo:** `IBOV11` (é o próprio índice: abertura = máxima = mínima = fechamento). Continua visível na Base.
- **Lotes:** `LOTE_PADRAO = 100`, editável por ticker. Item com `qtd` gravada usa a quantidade; item antigo sem `qtd` segue a regra antiga, para o histórico não mudar de número.
- **Calendário:** `FERIADOS_B3` fixo em `app/src/dados.js`, cobre **2026 e 2027** — estender antes de 2028 (e conferir a lista do `coleta_cotahist.py`). Leilão de fechamento tratado como 17:55. Maturidade do pregão: "cedo demais" (>90 min para o leilão), "quase" (25–90 min), "confiável" (<25 min, ~17h30).

## 7. O app, aba por aba (estado em out/2026)

Ordem: **Operar, Resultados, Swing, Estratégias, Configurações, Read me** (6 abas no rodapé do celular). O endereço acompanha a aba (`#operar`, `#acompanhar`…) e endereços antigos (`#comparar`, `#hoje`, `#base`…) levam ao lugar novo.

- **OPERAR** (sem sub-abas): "Ordens do leilão de fechamento" no topo (uma linha por papel, copiar ordens, ⬇ imagem que lança em Entradas reais); "Estratégias que você segue" recolhido (lista completa no botão "trocar"); papéis de cada estratégia em cartões, com ★ acompanhar e valor; "hoje: N papéis" pelo termômetro; no MIX sem repetir, quem foi barrado e quem subiu; aviso de exposição dobrada; bloco do Leilão de Abertura; relógio do leilão e barra de maturidade; painel "Resultados nos próximos dias" com correção manual.
- **RESULTADOS:** sub-aba **Realizado** (o que ele operou: grupos → mês → dia → papéis; fila "A organizar"; colunas do COTAHIST ⚙ e digitadas ✎; valor ↔ ações; ✎ ao lado do papel troca o papel na cesta do dia; vigências da cesta do Overnight padrão; escopo "intervalo inteiro" × "só as noites que operei") e sub-aba **Teórico** (o antigo COMPARAR: um gráfico com todas as séries, backtest roda uma vez na base inteira e o período só recorta — `recortarResultado`/`recortarResultados`; aviso de re-rodar só quando muda parâmetro; "Só as noites que operei"; contribuição por ativo; "⬇ Excel das operações"; modo diário em hastes na cor de cada série; "⬇ imagem").
- **SWING:** sinal do último pregão (entrada, alvo, stop, prazo), operações em andamento, radar de papéis a uma condição do sinal, histórico com gráfico por operação.
- **ESTRATÉGIAS:** sub-abas **Sinais do dia**, **Ranking e alocação** (saiu do OPERAR), **Mês a mês** (matriz OVER/POS/BENCH/IBOV de qualquer fonte, quadros empilháveis, PNG) e **Base** (estatísticas, upload manual de CSV, "Baixar consolidado", auditoria de eventos). "↻ sincronizar base" fica no menu "⋯ mais" (o app já baixa a base ao abrir).
- **CONFIGURAÇÕES:** taxa, termômetro, papéis por estratégia, janela, estratégias escondidas.
- **READ ME:** seções que abrem e fecham explicando o app inteiro (inclui a seção do Swing). Atualizar sempre que uma regra mudar.
- Marcação: ★ sobe para o topo; ✕ risca e manda para o fim (só visual). Calendário próprio em três níveis (dias → meses → anos), só pregão existente clicável, anos da esquerda para a direita.
