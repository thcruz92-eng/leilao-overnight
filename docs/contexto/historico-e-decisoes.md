# Histórico e decisões

## 1. Versões

Até a v36 o trabalho foi feito em conversas no claude.ai, com entrega de `App-vNN-fonte.jsx` + `app.js` e upload manual no GitHub. A partir de 14/10/2026, no Claude Code, cada entrega é um commit em branch `claude/...` + PR mesclado pelo Thiago; a "versão" mostrada no app passou a ser a data do build.

| Versão | Data | O que mudou |
|---|---|---|
| v1, v2 | jul/2026 | dois terminais de decisão em React; script Python/yfinance para 3 anos de OHLCV de 158 tickers |
| v9 | ago/2026 | Netlify, COTAHIST via GitHub Actions, cotação ao vivo por função serverless |
| v11–v13 | até 28/08 | sai Sharpe, entra Média/dia; Top N 30; calendário em três níveis; média aparada; backtest walk-forward; contribuição por ativo; validação esbuild + jsdom |
| v12 | 27/08 | excluir ativo (✕), ordenação em camadas, `cotacao.js` com cookie + crumb |
| v14 | 02–03/09 | motor de placar (41 indicadores), MIX, maturidade do pregão, liquidez unificada, correção do cron |
| v15 | 03/09 | aba de acompanhamento (★, fila, grupos); retorno = (abertura − fech. anterior) ÷ fech. anterior |
| v16 | 03/09 | período no backtest |
| v17 | 04/09 | 4 abas; barra global de parâmetros; entrada em reais com lotes; detector de furo; cesta padrão |
| v18 | 06/09 | filtro de evento societário na base; comparação em gráfico único; pipeline v2 |
| v19 | 07/09 | guia das estratégias e botão "?" que abre no clique |
| v20 | 07–08/09 | várias estratégias ao mesmo tempo no OPERAR |
| v21 | 08/09 | preço de venda real; benchmark em dois modos; regra da taxa formalizada |
| v22 | 09/09 | soma (opera) × composto (posição); drawdown corrigido de ~−8,96% para −14,77 pp |
| v23 | set | Longe da Máxima, Elástico Longo, Cabo de Guerra |
| v24 | set | Leilão de Abertura |
| v25 | 12/09 | RESULTADOS em hierarquia; grupos como séries; período por dia em todo o app; noite pela data da compra |
| v26 | 12/09 | uma só definição de liquidez; piso único no cabeçalho; exceções manuais marcadas |
| v27 | 12/09 | redistribuição visual (grade de 12 colunas), sem mexer em cálculo |
| v28 | set | poda dos 10% de maior volume na liquidez; emendas AZZA3, MBRF3, BHIA3 no motor |
| v29 | 12/09 | aba READ ME; mês a mês de qualquer estratégia; Excel das operações |
| v30 | 20/09 | nuvem compartilhada (Netlify Blobs) |
| v31 | 20/09 | backtest roda uma vez e o período recorta; "Só as noites que operei" |
| v32 | 22/09 | MIX sem repetir |
| v33 | 23/09 | R$ 10 mil padrão por papel, lotes de 100, valor ↔ ações |
| — | 23/09 | ícone e atalho instalável (PWA) |
| v34 | 23/09 | relatório de IR/DARF |
| v35 | 24/09 | termômetro 5/3; fila nova; 6 emendas de ticker; IBOV11 fora; configurações sincronizadas |
| v36 | 24/09 | fila nova retirada; régua "MIX sem repetir · sem termômetro" |

**Claude Code (PRs #1–#10, branch `claude/app-site-adjustments-l3mh5d`)**

| Data | O que mudou |
|---|---|
| 14/10 | cotações atualizáveis fora do pregão (Yahoo provisório só onde o COTAHIST não cobre); abertura do Yahoo só no pregão certo |
| 15/10 | fonte reconstruído do `app.js` e dividido em módulos (`app/src`); repaginada visual (tema, fontes Inter/JetBrains Mono, navegação com abas no rodapé do celular, endereço por aba, gráficos); tela inicial mais enxuta; resultado diário em hastes na cor de cada série; botão "⬇ imagem" nos gráficos |
| 15/10 | aba **Swing** + coleta da CVM (`coleta_cvm.py`, `resumo_fundamentos.py`); relatório de IR retirado; Read me atualizado |
| 20/10 | vigências na cesta do Overnight padrão |
| 21/10 | ordens do leilão por linha; Overnight padrão novo a partir de 20/10 |
| 22/10 | "⬇ imagem" lança em Entradas reais; trocar papel na cesta do dia; MGLU3 R$ 165 mil; MIX não sugere papéis do Overnight padrão; abas reorganizadas (Operar, Resultados [Realizado/Teórico], Swing, Estratégias) |
| 23/10 | regra do balanço dentro da noite + calendário de resultados do 3T26 (`coleta_resultados.py`, `dados/resultados_pesquisa.json`) |

Desde 23/10/2026 só houve commits automáticos de dados. Não há registro de trabalho de código depois disso.

## 2. Decisões tomadas e por quê

| Decisão | Por quê |
|---|---|
| COTAHIST como fonte, sem intraday | arquivo oficial da B3; roda em tablet Android; Profit é só Windows e limita a exportação |
| Cotação ao vivo grátis (Yahoo via Netlify) | recusou o plano pago do brapi.dev |
| Base lida do GitHub raw, não do Netlify | o commit diário não republica o site; economiza créditos |
| Filtro de evento na camada de dados | filtro por aba criou universos divergentes (MGLU3 só era barrado numa aba) |
| Uma regra de gap, sem classificar o evento | nenhum teste separa grupamento de queda real (AMER3) |
| Soma em vez de juros compostos | capital fixo e lucro sacado; compor mostrava 140,5% onde o real era 100,2% |
| Taxa na origem, uma vez por noite | todo número exibido tem que ser o que sobra na corretora |
| Um piso de liquidez, janela de 20 pregões | havia três medidas diferentes; papel que secou continuava passando |
| Poda do topo na liquidez | dias de pico habilitavam papel ilíquido (RCSL4 escolhido 9 noites; PLPL3, 19) |
| Total da estratégia com histórico cheio | ele não quer recalcular o passado com o universo de hoje |
| App não sugere valor a investir | quanto entra em cada papel é decisão do operador |
| Período pela data da compra | é como ele pensa ("a cesta do dia 08/09") |
| Backtest roda uma vez, período só recorta | a noite não depende do período; pedir re-rodar ao mudar data era errado |
| MIX sem repetir como estratégia nova, MIX original mantido | restrição real; os dois lado a lado medem o custo |
| No OPERAR a exclusão vem do ★ | a entrada real nem sempre é a teórica |
| Nuvem compartilhada sem login | mesmos dados no PC e no tablet, sem distinção de usuário |
| Termômetro 5/3 | ganho robusto: R$ 47 → R$ 70 por noite, tombo −10,5% → −8,0% |
| Fila nova retirada (v36) | com todo o passado empata com a original e só complicava a tela |
| Júri do MIX com as 8 | nenhuma combinação escolhida no passado bate o júri fixo fora da amostra |
| Prêmio e Cabo de Guerra no júri, mas não seguir isoladas | perderam força sozinhas; como confirmação continuam valendo |
| IBOV11 fora do universo | é índice, não papel |
| SOMA3, BRFS3, AXIA7 sem emenda | relação de troca ou outra classe, não continuidade de preço |
| Explicação em botão, nunca em hover | passar o mouse abria caixa sem querer |
| Sem número de versão na interface | o app tem que se explicar sozinho |
| Dados intraday adiados | 1 min passa de 100 MB no GitHub e o Yahoo só guarda 7 dias; 5 min para ~170 ativos em 1 ano cabe em ~39 MB mas teria que acumular do zero |
| Relatório de IR retirado (out/2026) | com o MIX repetindo papel em noites seguidas, a apuração deixava de servir |
| Cesta do Overnight padrão com vigências (out/2026) | trocar os papéis reescrevia o histórico inteiro |
| MIX não sugere papéis do Overnight padrão (out/2026) | pedido do Thiago; o porquê não ficou registrado no commit. O ★ na ordem mostra quando o MIX também apontou o papel |
| Não entrar com balanço dentro da noite (out/2026) | pedido do Thiago; o porquê não ficou registrado no commit |
| Horário de balanço do Yahoo ignorado | marca "após" até para quem divulga antes da abertura |
