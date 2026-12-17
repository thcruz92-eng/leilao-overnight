# Análise micro (papel × estratégia × indicador) — 24/09/2026

> **Correção (24/09, ao montar o v35):** a vantagem da fila nova medida abaixo dependia de onde o histórico da propensão começava — a pesquisa só contava a partir de 27/06/2023. Com todo o passado, como o app faz, a fila nova empata com a da v34. Números corrigidos na seção "Correção v35" no fim. O termômetro 5/3 continua valendo; a fila nova foi retirada no v36.

Continuação de `reavaliacao-estrategias-2026-09-24.md`. Base até 23/09/2026, motor do app v34, 810 noites, piso 40 MM, preço ≥ R$ 1, taxa 0,046%, sem repetir. Emendas extras usadas aqui (faltam no app): ELET3→AXIA3, ELET6→AXIA6, CCRO3→MOTV3, NTCO3→NATU3, TRPL4→ISAE4, ALSO3→ALOS3; IBOV11 fora do universo. Código: `pesquisa_micro.py` (painel, histórico do papel, simulador de fila).

## Cesta proposta ("MIX 2.0")
- Júri igual: 8 estratégias, top 6 de cada.
- Fila = nº de votos + 2 × percentil da **propensão de reversão** do papel entre os candidatos do dia (sai a prioridade do "cruzado").
- Propensão = média de (overnight do papel − overnight médio dos elegíveis naquela noite) nas noites em que o papel fechou com IBS ≤ 0,25, histórico até a véspera (aqui: só a partir de jun/2023 — ver correção), mínimo de casos: a pesquisa rodou com 1; o v35 usa 10 (senão neutro = percentil 0,5).
- Sem repetir o papel da véspera.
- Termômetro: 5 papéis se amplitude > 50% (mais da metade dos líquidos caiu); senão 3.

| Carteira | %/noite | Sharpe | Pior tombo | R$/noite (R$10k/papel) | R$/mês | 2023 | 2024 | 2025 | 2026 |
|---|---|---|---|---|---|---|---|---|---|
| Hoje (MIX-NR 3) | 0,159% | 3,00 | −10,5% | 48 | 965 | 0,140 | 0,116 | 0,193 | 0,186 |
| Fila nova, 3 | 0,201% | 3,62 | −7,6% | 60 | 1.221 | 0,187 | 0,188 | 0,198 | 0,234 |
| Fila nova + termômetro 5/3 | 0,186% | 3,76 | −5,4% | 79 | 1.593 | 0,176 | 0,160 | 0,182 | 0,237 |

Fila nova (3) − hoje: +0,042 pp/noite, t 2,67, IC95% bootstrap em blocos [+0,012; +0,071]; melhor em 89% das janelas de 6 meses; tirando qualquer um dos 25 papéis mais escolhidos, o ganho fica entre +0,026 e +0,045. 40 variações (peso 0,5–5 × 8 medidas de histórico): quase todas superam hoje.

## Cuidados
- Ganho da propensão vem sobretudo de papéis < R$ 5 e liquidez média: com preço ≥ R$ 5 some (+0,002 pp); com piso 100 MM some; com 60 MM continua (+0,027).
- Com 4–6 papéis fixos o ganho é pequeno (+0,001 a +0,005); ele aparece quando a carteira é concentrada (3) — no 5/3 vem dos dias de 3.
- Mais sensível ao horário: com 1 dia inteiro de atraso rende 0,110% (fila de hoje: 0,122%).
- O filtro de evento não escondeu queda de nenhuma escolha (só 3 noites descartadas, todas altas/grupamento).

## Achados micro
1. **Persistência por papel dentro da estratégia (walk-forward):** existe nas reversões — Reversão Clássica t 4,1 (terço pior histórico 0,046% × melhor 0,218%/noite; dif. +0,14/+0,17 pp nas duas metades), Fundo de Range t 4,8, Longe da Máxima t 2,2; MIX (3) dif. +0,07/+0,13. Não existe em Prêmio, Placar, Pânico, Elástico, Cabo de Guerra. Para papéis ≥ R$ 5, a propensão prevê dentro de Reversão, Fundo, Longe da Máxima e Elástico nas duas metades.
2. **Quem volta de forma consistente (positivo nas duas metades):** MGLU3 (t 5,1), COGN3 (5,2), IRBR3 (4,1), CXSE3 (3,9), CSAN3 (3,5), SANB11 (3,3), BEEF3 (3,3), CEAB3 (3,3), MRVE3 (3,2), EMBJ3 (3,0). Quem não volta: ABEV3, EQTL3, ENGI11, VBBR3, TOTS3, CPFE3, PETR3, CMIN3 (t −0,5 a −1,8). Da cesta padrão: MGLU3 e EMBJ3 voltam; PRIO3 (t 0,7), PETR4 (0,2), BRAV3 (0,7), CMIN3 (−0,5) não. PRIO3 no MIX: 42 noites, média 0,00%.
3. **Setor × estratégia: não repete** (117 células, 48% mesmo sinal, correlação −0,04). Setor no universo: correlação entre metades 0,33.
4. **612 cruzamentos estratégia × indicador:** correlação das diferenças entre metades 0,46; 119 significativos em 2023-24, 83% mantiveram o sinal, 36 significativos nas duas (acaso: ~1). Temas: mercado caiu no dia; fechou abaixo do VWAP; histórico do papel; mais votos; queda do topo/intradia; volatilidade. Calendário: Elástico no último dia do mês (+0,17/+0,26 pp) e Prêmio na véspera do rebalanceamento do Ibovespa (+0,41/+0,50, poucos casos).
5. **Machine learning (10 modelos, retreino mensal, 2024-01 a 2026-09):** IC diário 0,13–0,14 (t 23), mas carteira de 3 entre 0,163 e 0,201%/noite — nenhum superou a fila nova (0,204 no mesmo período). Linear (ridge) melhor que árvores. Importância (treino 2023-24, teste 2025-26): votos/notas das 8 estratégias 59%, fraqueza do dia 16%, resto ~0; histórico do papel −3% no universo inteiro (só ajuda dentro das reversões).
6. **Cesta fixa escolhida pelo passado (trimestral):** 0,09–0,11%/noite (cesta padrão 0,090%) — o ganho vem do sinal da noite, não de "papéis bons".
7. Lista negra (tirar propensão negativa): 0,179%/noite; tie-break por VWAP: não robusto; propensão dentro das reversões: melhora cada uma sozinha, não o MIX.

## Sugestões para o v35 (além das do doc anterior)
- Calcular a propensão de cada papel (acumulada, só passado) e mostrar na lista ("volta: alta/média/baixa").
- MIX: fila = votos + 2 × percentil da propensão; manter não-repetir; termômetro 5/3.
- Nova série no COMPARAR: "MIX 2.0" para acompanhar ao vivo contra o MIX-NR.
- Adicionar as 6 emendas de ticker e tirar o IBOV11.

## Checagem sem períodos fixos (walk-forward mês a mês, só com o passado)
O corte 2023-24 × 2025-26 foi só auditoria (padrão real × sorte), nunca entrou na decisão da noite. Refeito mês a mês, usando só o passado acumulado até o mês anterior:
- Fila nova × fila de hoje (histórico da propensão a partir de jun/2023 — ver correção): em 36 de 36 meses (desde out/2023) o passado já apontava a fila nova; seguir essa decisão deu 0,208%/noite contra 0,166% da fila de hoje no mesmo período. Com cortes em jan/24, jul/24, jan/25, jul/25 e jan/26 a fila nova fica à frente antes e depois de cada corte (+0,017 a +0,074 pp).
- Setor dentro da estratégia (medido com todo o passado, conferido no mês seguinte): 1.893 previsões, 52% de acerto de sinal, correlação 0,03 — confirma que setor não funciona.
- Cruzamentos estratégia × indicador (só os significativos em todo o passado até o mês): 4.021 previsões, 58,6% de acerto de sinal no mês seguinte, +0,064 pp no sentido previsto (t 11,7). Melhores: queda do topo 72%, histórico em dia de queda do mercado 73%, votos 70%, amplitude do dia 71%, VWAP 68%, propensão 66%.

## Correção v35 — fila nova com todo o passado
O painel da pesquisa começava no pregão 120 (27/06/2023), então a propensão só somava noites dali em diante. O app usa todo o passado da base (desde 02/01/2023). Refeito do jeito do app (motor JS do v35, conferido noite a noite contra a réplica Python), mínimo de 10 casos, peso 2:

| MIX sem repetir (piso 40 MM, líquido, 810 noites) | %/noite | Sharpe | Tombo | R$/noite (R$10k/papel) |
|---|---|---|---|---|
| v34: fila v34, 3 fixos | 0,159% | 2,99 | −10,5% | 47 |
| fila v34 + termômetro 5/3 | 0,162% | 3,19 | −8,0% | 70 |
| fila nova, 3 fixos | 0,175% | 3,04 | −9,3% | 52 |
| fila nova + termômetro 5/3 | 0,157% | 3,04 | −6,7% | 68 |

- Início do histórico da propensão em 0, 20, 40, 60, 80, 100, 120 pregões: fila nova 5/3 vai de 0,157% a 0,189%; 3 fixos de 0,175% a 0,198% — a vantagem medida antes dependia desse corte.
- Variações (janela móvel 120/250/500 noites, winsorização ±2/3%, encolhimento 10/30, peso 1–3, mínimo 5–20 casos): nenhuma supera a fila v34 com termômetro de forma consistente; diferenças de −0,014 a +0,006 pp/noite, |t| < 1,1. Cauda das 5% piores noites igual (−1,74% × −1,77%).
- Fila nova − fila v34 (ambas 5/3), por semestre: −0,05, −0,01, −0,02, −0,04, −0,03, +0,01, +0,04, +0,02 pp — a v34 foi melhor até 2025-1, a nova desde 2025-2.
- Walk-forward mês a mês com todo o passado entre as 4 configurações: escolhe sempre "fila nova, 3 fixos" (0,170% × 0,160% da v34 + termômetro no mesmo período), mas o ganho dela vem de 2023-2 e 2024; desde 2025 é ~0.
- MIX podendo repetir: fila v34 + termômetro 0,190% (Sharpe 3,53, tombo −7,2%); fila nova + termômetro 0,175%.
- Conclusão revista: o ganho firme da v35 é o termômetro (R$ 47 → R$ 68–70 por noite, tombo −10,5% → −6,7%/−8,0%). A fila nova não tem vantagem robusta. Decisão do Thiago (24/09): a fila nova saiu no v36 — o MIX usa a ordem original (confirmados pelas duas famílias → votos → nota) com o termômetro 5/3, e o COMPARAR ganhou a régua "MIX sem repetir · sem termômetro" (0,159%, R$ 47/noite, tombo −10,5%) contra o MIX sem repetir com termômetro (0,162%, R$ 70/noite, tombo −8,0%). Código: `checagem_fila_v35.py`.
