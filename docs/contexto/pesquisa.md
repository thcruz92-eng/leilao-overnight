# Resultados de pesquisa

Relatórios completos em `docs/pesquisa/`; scripts em `pesquisa/`. Os números abaixo são da base até 23/09/2026 — refazer antes de usar como argumento.

## 1. Primeira análise (início de jul/2026)

- Reversão superou momentum: comprar após queda de 2%+ com fechamento nos 15% inferiores da faixa deu ~+0,21% por operação, 59% de acerto.
- Rebalanceamento diário com janela de 10 dias deu o melhor Sharpe walk-forward (~3,26–3,96).
- Sexta → segunda foi o overnight mais forte; quinta → sexta, estruturalmente fraco (não se confirmou depois: ver §3, item 9).

## 2. Pesquisa do motor de placar (v14, set/2026)

41 indicadores testados contra o overnight em 226.747 linhas (356 ativos, 913 pregões, jan/2023 a ago/2026). 2023–2024 dentro da amostra, 2025–2026 fora. Daí saíram as estratégias de placar e o MIX.

## 3. Reavaliação de 24/09/2026 (`docs/pesquisa/reavaliacao-estrategias-2026-09-24.md`)

810 noites (compras de 27/06/2023 a 22/09/2026), piso 40 MM, preço ≥ R$ 1, 6 papéis por estratégia, MIX com 3, taxa 0,046%, soma. Réplica Python conferida contra o app (mesmas noites, papéis e retornos nas 11 carteiras).

| Estratégia | Média líquida/noite | 2026 | Com 1 dia de atraso | Veredito |
|---|---|---|---|---|
| Reversão Clássica | 0,149% | 0,224% | 0,094% | júri |
| Fundo de Range | 0,147% | 0,201% | 0,118% | júri |
| Placar Geral | 0,147% | 0,154% | 0,120% | júri |
| Pânico (34% das noites) | 0,229% | 0,308% | 0,090% | júri |
| Longe da Máxima | 0,122% | 0,184% | 0,099% | júri (a mais fraca da REV) |
| Elástico Longo | 0,151% | 0,185% | 0,093% | júri (a que mais faz falta no MIX) |
| Prêmio Overnight | 0,076% | 0,013% | 0,085% | não seguir sozinha; fica no júri |
| Cabo de Guerra | 0,125% | 0,071% | 0,119% | não seguir sozinha; fica no júri |
| MIX (repete) | 0,190% | 0,208% | 0,147% | referência teórica |
| **MIX sem repetir (3)** | **0,159%** | **0,187%** | 0,127% | a operável |
| Consenso (repete) | 0,197% | 0,243% | — | sem repetir: 0,182% em 88% das noites |
| MÉDIA / APARADA / Queda Forte | 0,050% / 0,064% / 0,083% | — | — | sugerido remover |
| Leilão de Abertura | 0,235%/dia | 0,258% | — | segue forte; é day trade |
| Cesta padrão | 0,090% | 0,063% | — | régua |
| Universo inteiro, peso igual | 0,007% | — | — | o ganho é seleção, não mercado |

Achados:

1. **O termômetro é o ganho firme.** Depois de dia de queda os 5 primeiros da fila rendem 0,20–0,27%/noite; depois de dia de alta só o primeiro paga bem (0,12%). Limiar robusto (amplitude 50–60%).
2. Com a regra de não repetir, 3 papéis fixos passaram do limite de tombo (~8%): −10,7%. 5 fixos: −8,0%; 6: −6,7%.
3. **Júri do MIX: não mexer.** 8.178 combinações testadas; correlação do ranking 2023–24 × 2025–26 = −0,05. Nenhuma remoção isolada é significativa.
4. A família hábito sozinha perdeu força (Prêmio 0,134% → 0,013%; Cabo de Guerra 0,193% → 0,071% de 2023 a 2026), mas vale como confirmação: papel cruzado rendeu 0,268% em 2026 contra 0,090% do não cruzado.
5. 26 indicadores novos testados. O melhor (fechamento ÷ VWAP − 1, IC −0,109) melhora cada reversão isolada mas **não melhora o MIX**. 5 estratégias novas construídas; nenhuma melhora o MIX.
6. A regra de não repetir custa ~0,031 pp/noite no período todo (0,006 pp nos últimos 12 meses). Segurar o papel repetido durante o dia é pior.
7. Liquidez × ganho (MIX sem repetir, 3/5 papéis): 40 MM 0,159/0,150%; 60 MM 0,139/0,121%; 100 MM 0,128/0,113%; 150 MM 0,102/0,082%.
8. Hora da decisão: com 1 dia inteiro de atraso o MIX sem repetir ainda rende 0,127% (80% do teórico). Para Pânico, Reversão e Elástico isolados o atraso pesa (perdem 61%, 37% e 38%).
9. Todos os dias da semana positivos no MIX sem repetir (quinta o mais fraco, 0,124%); nada a pular.

## 4. Análise micro e a "fila nova" (`docs/pesquisa/analise-micro-2026-09-24.md`)

- Testou-se ordenar a fila do MIX por votos + 2 × percentil da **propensão de reversão** do papel. Na primeira medição parecia ganhar +0,042 pp/noite.
- **Correção ao montar a v35:** a vantagem dependia de onde o histórico da propensão começava. Com todo o passado, como o app faz, empata com a fila original (`pesquisa/checagem_fila_v35.py`).

| MIX sem repetir (piso 40 MM, 810 noites) | %/noite | Sharpe | Tombo | R$/noite (R$ 10 mil/papel) |
|---|---|---|---|---|
| fila original, 3 fixos | 0,159% | 2,99 | −10,5% | 47 |
| **fila original + termômetro 5/3** (em uso) | **0,162%** | **3,19** | **−8,0%** | **70** |
| fila nova, 3 fixos | 0,175% | 3,04 | −9,3% | 52 |
| fila nova + termômetro 5/3 | 0,157% | 3,04 | −6,7% | 68 |

- **Decisão do Thiago (24/09):** a fila nova saiu na v36. O MIX usa a ordem original com o termômetro 5/3; o Teórico tem a régua "MIX sem repetir · sem termômetro".
- Persistência por papel existe dentro das reversões (Reversão Clássica t 4,1; Fundo de Range t 4,8), não nas demais. Voltam de forma consistente: MGLU3, COGN3, IRBR3, CXSE3, CSAN3, SANB11, BEEF3, CEAB3, MRVE3, EMBJ3. Não voltam: ABEV3, EQTL3, ENGI11, VBBR3, TOTS3, CPFE3, PETR3, CMIN3. Da cesta padrão original: MGLU3 e EMBJ3 voltam; PRIO3, PETR4, BRAV3 e CMIN3 não (PRIO3 no MIX: 42 noites, média 0,00%).
- Setor × estratégia não repete. Machine learning (10 modelos, retreino mensal) não superou a fila simples. Cesta fixa escolhida pelo passado rende 0,09–0,11%/noite — o ganho vem do sinal da noite, não de "papéis bons".

## Lição de método

Toda melhoria que "aparece" no backtest precisa ser conferida fora da amostra e com a mesma semântica do app (histórico desde o início da base, mesmo filtro de liquidez, mesma regra de não repetir). A fila nova e várias combinações de júri pareciam boas e não eram.
