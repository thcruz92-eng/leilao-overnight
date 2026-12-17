# Reavaliação das estratégias overnight — 24/09/2026

**Base:** `base_b3.json` gerada em 24/09/2026 02:52 (último pregão 23/09/2026), 351 ativos.
**Motor:** réplica em Python do motor do app v34 (`pesquisa_motor_v34.py`), conferida contra o próprio código do app rodando em Node — mesmas noites, mesmos papéis e mesmos retornos nas 11 carteiras (8 de placar + MIX, MIX-NR, Consenso).
**Período:** 810 noites (compras de 27/06/2023 a 22/09/2026). **Parâmetros:** piso 40 MM (padrão do app), preço ≥ R$ 1, 6 papéis por estratégia, MIX com 3, taxa 0,046%/noite, soma (capital fixo). Toda escolha usa só dados até o fechamento de D.

## Estratégias atuais (média líquida por noite)

| Estratégia | Período todo | 2026 | 1 dia de atraso | Veredito |
|---|---|---|---|---|
| Reversão Clássica | 0,149% | 0,224% | 0,094% | júri |
| Fundo de Range | 0,147% | 0,201% | 0,118% | júri |
| Placar Geral | 0,147% | 0,154% | 0,120% | júri |
| Pânico (34% das noites) | 0,229% | 0,308% | 0,090% | júri |
| Longe da Máxima | 0,122% | 0,184% | 0,099% | júri (a mais fraca da família REV) |
| Elástico Longo | 0,151% | 0,185% | 0,093% | júri — a que mais faz falta no MIX |
| Prêmio Overnight | 0,076% | 0,013% | 0,085% | não seguir sozinha; fica no júri |
| Cabo de Guerra | 0,125% | 0,071% | 0,119% | não seguir sozinha; fica no júri |
| MIX (repete) | 0,190% | 0,208% | 0,147% | referência teórica |
| **MIX sem repetir (3)** | **0,159%** | **0,187%** | 0,127% | a operável |
| Consenso (repete) | 0,197% | 0,243% | — | sem repetir: 0,182% em 88% das noites |
| MÉDIA / APARADA / REVERSÃO v13 | 0,050% / 0,064% / 0,083% | — | — | remover (MÉDIA ≈ APARADA, corr 0,94) |
| Leilão de Abertura (intradiária) | 0,235%/dia | 0,258% | — | segue forte; é day trade |
| Cesta padrão (régua) | 0,090% | 0,063% | — | — |
| Universo inteiro, peso igual | 0,007% | — | — | o ganho é seleção, não mercado |

## Achados

1. **Termômetro do dia decide quantos papéis** (principal ganho). MIX-NR com 5 papéis quando mais da metade dos líquidos caiu no dia (amplitude > 50%) e 3 quando não: 0,170%/noite, Sharpe 3,35, pior tombo −8,0%, ≈ R$ 73/noite com R$ 10 mil por papel (média de 4 papéis). *(Com as 6 emendas de ticker e sem IBOV11, como no v35: 0,162%/noite, Sharpe 3,19, tombo −8,0%, R$ 70/noite — ver "Correção v35" em `analise-micro-2026-09-24.md`.)* Hoje (3 fixos): 0,159%, Sharpe 3,02, tombo −10,7%, ≈ R$ 48/noite. Melhor nos 4 anos, também com piso de 100 MM; limiar robusto (−0,25% a 0% no retorno médio, ou amplitude 50–60%). Depois de dia de queda os 5 primeiros da fila rendem 0,20–0,27%/noite; depois de alta só o 1º paga bem (0,12%), os demais 0,04–0,09%. Diferença queda × alta: t = 2,8. Parte é do mercado (universo +0,038% × −0,024%) e parte é seleção (excesso +0,177 × +0,129 pp).
2. **Com a regra de não repetir, 3 papéis fixos passaram do limite de tombo** usado no v23 (~8%): −10,7%. 5 fixos: −8,0%; 6 fixos: −6,7%. Cada papel extra da fila ainda rende ~0,13–0,14%/noite.
3. **Júri do MIX: não mexer.** 8.178 combinações (8 atuais + 5 novas) no MIX-NR. As 20 melhores escolhidas com 2023-24 renderam 0,162% em 2025-26; o júri atual, 0,189%; mediana de todas, 0,163%. Correlação ranking 2023-24 × 2025-26 = −0,05. Seleção dinâmica (janela móvel) também não bate o júri fixo de forma consistente. Nenhuma remoção isolada é significativa (|t| < 1,4); "sem Prêmio" ajuda com 3 papéis e atrapalha com 5–6.
4. **Família hábito (PER) sozinha perdeu força** (Prêmio 0,134% → 0,013%; Cabo de Guerra 0,193% → 0,071% de 2023 a 2026), mas como confirmação continua valendo: no MIX-NR, papel cruzado (REV+PER) rendeu 0,268% em 2026 contra 0,090% do não cruzado (2024: 0,155 × 0,072). Papel com 7–8 votos: ~0,27–0,31%.
5. **Indicadores novos (26 testados).** Melhor: fechamento ÷ VWAP do dia − 1 (VWAP = volume/quantidade do COTAHIST): IC −0,109 (t −19,5), por ano −0,06/−0,11/−0,12/−0,12; informação própria além de IBS + queda do topo + faixa de 20 (IC parcial −0,037, t −9). Somado às reversões melhora cada uma isolada (Reversão +0,009, Longe da Máxima +0,013, Pânico +0,018 pp), mas **não melhora o MIX** (−0,012 a +0,005 pp, t < 1,2). A cotação ao vivo (Yahoo) não traz VWAP — o app estima volume com preço típico, que não tem informação além do IBS. Volume relativo, tendência de liquidez e tamanho: IC ≈ 0. Hábito intradia (intraMean20), distância da mínima de 52 semanas e retorno de 120: estáveis, já cobertos por Cabo de Guerra e Elástico. 5 estratégias novas construídas (VWAP, VWAP com filtro, Escorrega de Dia, Fundo do Ano, Reversão em Volátil): nenhuma melhora o MIX; Escorrega piora.
6. **Regra de não repetir** custa ~0,031 pp/noite no período todo (MIX 0,190 × MIX-NR 0,159), 0,006 pp nos últimos 12 meses com 3 papéis. Segurar o papel repetido durante o dia é pior: no dia seguinte os papéis do MIX caem em média 0,36% da abertura ao fechamento (−2,1% quando o MIX os escolheria de novo). Se a causa for day trade: IN RFB 1.585/2015, art. 65, §1º, I define day trade na mesma instituição intermediadora — repetir por outra corretora não caracteriza (confirmar com contador). Regra 5/3 repetindo: 0,189%/noite.
7. **Liquidez × ganho:** MIX-NR 3/5 papéis — piso 40 MM: 0,159/0,150%; 60 MM: 0,139/0,121%; 100 MM: 0,128/0,113%; 150 MM: 0,102/0,082%. Teto por papel a 0,1% do volume: R$ 40 mil / 60 / 100 / 150 mil.
8. **Hora da decisão:** com 1 dia inteiro de atraso o MIX-NR ainda rende 0,127% (80% do teórico) — o retrato das 16h40 não é risco grande para o MIX; para Pânico, Reversão e Elástico isolados é (perdem 61%, 37% e 38%).
9. **Calendário:** todos os dias da semana positivos no MIX-NR (quinta o mais fraco, 0,124%); nada a pular.
10. **Dados:** IBOV11 entra no universo (é o índice: abertura = máxima = mínima = fechamento; 189 dias elegíveis) — excluir. O filtro de evento descartou só 3 papéis do MIX-NR em 810 noites (BRKM5 +21,5% e SANB11 +13,8% reais, MGLU3 grupamento) — deixa o backtest conservador.

## Sugestões para o v35
- OPERAR: número de papéis do MIX-NR pelo termômetro (amplitude > 50% → 5; senão 3), mostrando "hoje: N papéis" e o motivo.
- COMPARAR / mês a mês: série "MIX-NR termômetro" para acompanhar a regra.
- Remover MÉDIA, MÉDIA APARADA e REVERSÃO v13 (e o controle "Janela (pregões)", que só servia a elas).
- Excluir IBOV11 (ou qualquer ativo com abertura = máxima = mínima = fechamento) do universo.
- Aviso em Prêmio e Cabo de Guerra: não seguir isoladas.
- Opcional/futuro: VWAP ao vivo via barras de 5 min do Yahoo, só se for seguir estratégias isoladas.
