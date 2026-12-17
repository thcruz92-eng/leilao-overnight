# O clube e de onde veio este contexto

## 1. Quem usa e como

- O Thiago é trader ativo na B3 e opera por uma **estrutura de clube de investimentos** ("JC Clube de Investimentos" é o nome do Project no claude.ai).
- Trabalha em escala 14 dias embarcado / 14 de folga; usa o app principalmente no **tablet Android** e também no PC. Base maior = app mais lento para abrir no tablet.

## 2. O que está registrado sobre o clube

- Restrições operacionais citadas na análise de jul/2026: estar **investido toda noite** (sem caixa); posição máxima por papel de **0,1% do volume médio diário**; alvo de **R$ 1 milhão por noite**, teto de **R$ 2 milhões**.
- Operação feita pelo clube (CNPJ) não gera DARF para o cotista (IR retido pelo administrador no resgate).

**Não registrado:** membros, papéis, quem decide e quem executa; estatuto, administrador, corretora, política de aportes e resgates; significado de "JC".

**A confirmar:** as restrições de julho (R$ 1–2 milhões por noite, sempre investido) e a prática registrada depois (R$ 10 mil por papel, 3 a 5 papéis por noite, estratégias que às vezes não operam; cesta do Overnight padrão de R$ 455 mil até out/2026 e R$ 205 mil depois) descrevem escalas diferentes. Não há registro de qual vale para o clube e qual é operação pessoal.

## 3. Fontes deste contexto

- **Project "JC Clube de Investimentos" no claude.ai:** memória do projeto (visão geral, aprendizados, forma de trabalhar), documento de migração de 10/10/2026, relatórios de pesquisa e scripts (copiados para `docs/pesquisa/` e `pesquisa/`), fonte da v36 (copiado para `historico/`). Lá ainda ficam `App-v34-fonte.jsx`, `App-v35-fonte.jsx`, `app.js` da v34 e `consolidado_overnight_20260828.csv` (base exportada: 226.746 linhas, `;`, decimal com vírgula; ativo; data dd/mm/aaaa; abertura; máxima; mínima; fechamento; volume financeiro; quantidade).
- **Sessão no Claude Code** de out/2026: https://claude.ai/code/session_01RxXVmYc2DEirZqEEekqiBC (PRs #1–#10).
- **Histórico do git** deste repositório.

## 4. Conversas antigas no claude.ai (para consulta do Thiago)

| Data | Assunto | Versão | Link |
|---|---|---|---|
| 10/10/2026 | documento de contexto para a migração | — | https://claude.ai/chat/57120dc0-7066-4af4-8134-e09e55c54f34 |
| 27/09/2026 | prompt para o projeto de day trade | — | https://claude.ai/chat/4560836e-d2ab-496a-830e-843fa9ae06eb |
| 24/09/2026 | estratégias e backtests revisados | v35, v36 | https://claude.ai/chat/83ad9de8-71db-890b-a153-1f97dea4cbf2 |
| 23/09/2026 | ícone/PWA e relatório de IR/DARF | v34 | https://claude.ai/chat/25073b6d-cf99-47da-97fa-841c36f3ddbd |
| 23/09/2026 | R$ 10 mil padrão e lotes | v33 | https://claude.ai/chat/1b83b62d-5dae-4521-bd6a-ee22f34d307b |
| 22/09/2026 | MIX sem repetir | v32 | https://claude.ai/chat/9e9f513a-da1a-4704-8374-04ffb213f882 |
| 20/09/2026 | sincronização entre aparelhos; recorte do backtest | v30, v31 | https://claude.ai/chat/42861e18-1517-45f1-a485-f0662a28531a |
| 12/09/2026 | READ ME, mês a mês, Excel | v29 | https://claude.ai/chat/b247188c-b4a7-4f01-b388-4a1523d29ad9 |
| 12/09/2026 | redistribuição visual | v27 | https://claude.ai/chat/531a1c81-d723-4d18-b178-f7b422eebd8e |
| 12/09/2026 | grupos, período por dia, liquidez única | v25, v26 | https://claude.ai/chat/94ff7e8c-1119-46ae-9c95-66249abe8ac6 |
| 11/09/2026 | levantamento de splits e grupamentos | — | https://claude.ai/chat/f06cccd6-1eb9-407d-a0df-1c3a1bfa41c9 |
| 09/09/2026 | soma × composto | v22 | https://claude.ai/chat/16e778f7-e838-45c6-868c-57de249167fa |
| 08/09/2026 | taxa e preço de venda real | v21 | https://claude.ai/chat/bd1f2f77-5673-4c0e-b9f2-a9ff82d58659 |
| 08/09/2026 | várias estratégias no OPERAR | v20 | https://claude.ai/chat/fec9e4d4-fc9b-4682-9b5c-aeab5b68c5d7 |
| 07/09/2026 | guia das estratégias e botão "?" | v19 | https://claude.ai/chat/1122ec08-c9cb-4b39-aff2-4a98a0e8ceda |
| 06/09/2026 | pipeline v2 e filtro de evento | v18 | https://claude.ai/chat/85020138-6d1d-4d35-b472-d7fad894da1d |
| 04/09/2026 | 4 abas e correção da coleta | v17 | https://claude.ai/chat/fa08f96c-66e6-4695-9845-aa068b73214d |
| 03/09/2026 | motor de placar, 41 indicadores, MIX | v14 | https://claude.ai/chat/c14357f5-940c-45ad-9720-36b45ab280ba |
| 28/08/2026 | calendário, média aparada, backtest | v11–v13 | https://claude.ai/chat/a50fbbcf-1e0b-41df-ac3c-a8124e3d20a0 |
| 27/08/2026 | histórico incompleto, excluir ativo, Yahoo | v12 | https://claude.ai/chat/756228d2-6973-4f40-b994-2eafbcd6196d |

O Claude Code não abre esses links; são para o Thiago, se for preciso recuperar algo.
