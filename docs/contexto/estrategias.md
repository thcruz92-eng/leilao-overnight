# Estratégias e critérios

Tudo é calculado com informação **até o fechamento de D** e realizado na abertura de D+1. Nenhum indicador olha o futuro. Peso igual entre os papéis escolhidos (exceto a cesta do Overnight padrão). Código atual: `app/src/estrategias.js`. Réplica em Python do motor (v34): `pesquisa/pesquisa_motor_v34.py`.

## 1. Indicadores

IBS (posição do fechamento na faixa do dia), RSI de Wilder 14 e 2, posição na faixa de 20 e 60 pregões, %B de Bollinger (20, 2), distância da média de 20 e 200, retorno de 5 e 20 pregões, liquidez podada de 20, taxa de acerto do overnight em 60 e 120, média do overnight em 60 e 120, média aparada do overnight em 20, último gap, queda do topo (fechamento ÷ máxima − 1), intradia (fechamento ÷ abertura − 1), média intradia de 20, cabo de guerra (`tugWar` = média do overnight em 60 − média intradia em 20).

**Termômetro do mercado:** `amplitude` = fração dos papéis líquidos (liq20 > R$ 5 MM, mínimo 20 papéis) que caiu no dia; `retMercado` = retorno médio deles.

**Nota:** cada indicador vira **percentil do dia** entre os elegíveis, já orientado (1 = melhor para o overnight), antes de somar com os pesos. Mínimo de 8 elegíveis no dia.

## 2. Motor de placar — as 8 estratégias do júri

| Estratégia (id) | Família | Filtro de entrada | Pesos da nota |
|---|---|---|---|
| Reversão Clássica (`reversao`) | REV | IBS ≤ 0,20 e RSI14 < 45 | IBS 2, RSI14 1, faixa20 1 |
| Fundo de Range (`fundorange`) | REV | faixa60 < 0,30 e IBS < 0,40 | faixa60 2, IBS 1, dist. média20 1 |
| Pânico de Mercado (`panico`) | REV | regime: amplitude > 60% | IBS 2, faixa60 1, RSI14 1 |
| Longe da Máxima (`teto`) | REV | nenhum | queda do topo 2, IBS 1, faixa20 1 |
| Elástico Longo (`elastico`) | LNG | dist. média200 < −5% | dist. média200 2, ret20 1, IBS 1 |
| Prêmio Overnight (`premio`) | PER | acerto120 > 50% | acerto120 1, média120 1, acerto60 1 |
| Cabo de Guerra (`tracao`) | PER | tugWar > 0 | tugWar 2, acerto60 1, intradia20 1 |
| Placar Geral (`placar`) | MIX | nenhum | IBS, faixa60, RSI14, acerto120, média120, último gap — todos 1 |

Famílias: **REV** = reversão (o papel apanhou), **PER** = hábito/persistência (o papel costuma abrir em alta), **LNG** = longo prazo. Três escalas de reversão: Clássica olha o dia, Fundo de Range o trimestre, Elástico o ano. Cada estratégia vota nos seus primeiros ("Papéis por estratégia" em Configurações; a pesquisa usou 6).

## 3. Carteiras combinadas

- **MIX · peso igual** (`mix`): junta os votos das 8. Fila: primeiro quem tem voto das duas famílias (REV **e** PER — "cruzado"), depois mais votos, depois melhor nota. Quantidade pelo termômetro. Pode repetir papel — é a **referência teórica**.
- **MIX sem repetir** (`mix_nr`): mesma fila, mas o papel da noite anterior não entra; a vaga vai para o próximo. **É a carteira operável.** (Regras da "noite anterior" em `regras-de-negocio.md` §4.)
- **MIX sem repetir · sem termômetro** (`mix_nr_fixo`): régua só para comparar, sempre com o número de papéis dos dias normais. Não aparece no OPERAR.
- **Consenso Cruzado** (`consenso`): só papel com voto de REV e de PER ao mesmo tempo. Se não houver, não opera.
- **Termômetro:** `TERMOMETRO_PADRAO = { queda: 5, normal: 3, limiar: 50 }` — 5 papéis quando mais de 50% dos líquidos caíram no dia, 3 nos demais. Ajustável em Configurações.
- No OPERAR (out/2026): o MIX não sugere papéis da cesta do Overnight padrão vigente e pula papel com balanço dentro da noite (ver `regras-de-negocio.md`). Backtests não mudam por isso.

## 4. Motor de janela (as três originais, v13)

- **Escolha pela MÉDIA:** média simples do overnight na janela (controle "Janela (pregões)", padrão 10); Top N.
- **Escolha pela MÉDIA APARADA:** igual, descartando 10% de cada ponta.
- **Queda Forte no Fundo** (antes "REVERSÃO v13"): caiu 2% ou mais no dia e fechou nos 15% mais baixos da faixa. Pode não operar.
- O controle "Janela (pregões)" só afeta essas três.
- A reavaliação de 24/09/2026 sugeriu removê-las (rendem 0,05–0,08%/noite, MÉDIA ≈ APARADA). **Não foi decidido** — ver `pendencias.md`.

## 5. Leilão de Abertura (motor intradiário, v24)

Compra no leilão de abertura, vende no leilão de fechamento do mesmo pregão. Às 10h ordena os líquidos pelo gap da abertura (peso 2, invertido) e pela frequência de gap positivo em 60 pregões até a véspera (peso 1, invertido). Top 8.

- Margem histórica: 0,266%/dia **no preço do leilão**; entrando 0,1% acima sobra 0,165%; 0,2% acima, 0,065%; 0,3% acima, negativa. É trade de leilão, não de tela — o painel mostra quanto da margem já foi embora.
- Correlação com o overnight: −0,006. Volume não ajudou em nenhuma forma testada.

## 6. Swing (out/2026) — "demanda retraída em empresa lucrativa"

Código: `app/src/swing.js` (regra) e `swing.jsx` (tela). Comprar no fechamento do sinal e segurar dias/semanas.

Sinal (tudo no fechamento do mesmo pregão):
1. divergência altista de IFR(14): nos últimos 10 pregões o preço fez fundo abaixo do fundo dos 20 anteriores e o IFR não (fundo do IFR ≥ 3 pontos acima);
2. volume secando: média de 10 pregões ≤ **0,792** × média de 60;
3. preço abaixo da média de 200;
4. lucro dos últimos 12 meses positivo (balanço entregue à CVM até o pregão anterior — `public/fundamentos.json`);
5. liquidez média de 20 pregões ≥ R$ 20 mi e preço ≥ R$ 1.

Depois de um sinal, o mesmo papel só volta a sinalizar 12 pregões depois. Saída: **Padrão** alvo +12% / stop −10% / 30 pregões, ou **Curta** +10% / −10% / 20. Stop/alvo pela abertura se ela já passar do nível; senão pela mínima/máxima do dia (stop primeiro se os dois forem tocados); senão no fechamento do último pregão do prazo. Resultado líquido de taxa. Balanço dentro da noite → "ESPERE O BALANÇO".

Estudo (2023–26, regra escolhida em 2023–24 e conferida em 2025–26): +2,1% e +4,2% por operação com a saída padrão, contra −0,6% e +2,2% de um papel qualquer com as mesmas saídas.

## 7. Referências e benchmarks

- **Cesta do Overnight padrão:** a régua (ver `regras-de-negocio.md` §8).
- **Benchmark de ticker** em dois modos: "manter" (posição, sem taxa, composto) ou "comprar toda noite" (opera, com taxa, soma).
- **Renda fixa** (% a.a.), **benchmark importado** por planilha (csv/xlsx: data; resultado diário), **IBOV**.
- Grupos do RESULTADOS aparecem como séries tracejadas ("◆") no Teórico.
