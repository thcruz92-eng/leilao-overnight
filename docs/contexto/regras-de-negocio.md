# Regras de negócio

Regras que o Thiago declarou como fixas para o app inteiro. Qualquer mudança de código precisa respeitá-las. Origem: conversas no claude.ai (jul–set/2026) e sessões no Claude Code (out/2026).

## 1. Taxa

- Todo resultado, em toda aba e em todo ambiente, é **líquido da taxa por operação**. Quando ele vê "rendeu 1%", já é pós-taxa.
- A taxa é descontada **na origem** (`serieDoAtivo` em `dados.js`), para todas as abas herdarem.
- É **uma cobrança por noite operada**, cobrindo compra + venda juntas — não é por perna. Valor padrão: **0,046%** (editável em Configurações).
- Noite sem operação não paga taxa.
- Para comparações: **o que opera paga, o que só fica posicionado não**. POS, IBOV e benchmarks de comprar-e-ficar não levam taxa. Benchmark que opera toda noite (ex.: comprar BOVA11 no fechamento e vender na abertura todo dia, rótulo "BOVA11 ON") leva.

## 2. Capital e acumulação

- O aporte é sempre o **mesmo valor nominal**. Não reinveste lucro, não aumenta aporte, não muda o valor por papel. O lucro sai para o caixa.
- Como a base de capital nunca muda, a agregação no tempo (dia → mês → ano → total) é **SOMA, não juros compostos**.
- Ele quer o número do dia, do mês e do ano "cru" (só líquido da taxa), porque é isso que usa para decidir.
- Composição continua valendo para o que é posição (POS, IBOV, renda fixa).
- No código: "regime de acumulação" `OPERA` (base fixa, soma, paga taxa) × `POSICAO` (composto, sem taxa).
- Drawdown ("tombo") em base fixa é medido em **pontos percentuais do capital** (eq − pico), não relativo ao pico.
- Não existe chave "composto/soma" no overnight — a composição foi substituída de vez. Capital investido não entra nos cálculos históricos: só percentuais.

## 3. Liquidez

- Thiago **não opera, em hipótese nenhuma e em nenhuma estratégia**, papel cuja média de volume financeiro dos últimos 20 pregões esteja abaixo do piso que ele define.
- O piso é **um número só**, definido por ele (campo no cabeçalho), e vale para todos os motores. Não importa se o universo diminuir. Padrão: **R$ 40 MM**.
- A média descarta os **10% de pregões de maior volume** da janela (2 de 20) antes de calcular — dia de pico não habilita papel. A poda é só no topo; dia fraco continua contando.
- A janela são os últimos 20 pregões **do mercado**; o papel precisa ter negociado em pelo menos metade deles.
- Uma só função (`liquidezNoDia`) para tudo. Antes havia três medidas (20, janela do cabeçalho, 60) e papel que secou continuava passando.
- **Única exceção:** o que ele escolhe à mão (cesta do Overnight padrão e lançamento direto em grupo) passa, mas fica marcado ("▼ liq").
- No painel de resultado por papel, o total da estratégia continua sendo o **histórico cheio**. Ele **não quer** chave que recalcule só com o universo líquido de hoje; papel que hoje não passa no piso ou saiu da base fica marcado na lista.
- Preço mínimo do papel: R$ 1.
- (Swing tem piso próprio: R$ 20 mi e preço ≥ R$ 1 — ver `estrategias.md`.)

## 4. Operação

- Compra só em **lotes de 100** (lote editável por ticker em `ovr3:lotes`; FII negocia em lote 1).
- Padrão de **R$ 10.000 por papel** selecionado no OPERAR. Valor e quantidade seguem para o RESULTADOS com conta automática nos dois sentidos (mexeu no valor → ações; mexeu nas ações → valor). Valor → ações sempre arredonda **para baixo** no lote; se não dá 1 lote, zero.
- O app **não sugere quanto investir**: lista papéis e preços; o valor é decisão dele.
- **Não repete o mesmo papel em duas noites seguidas.** Daí a estratégia "MIX sem repetir".
  - No backtest e no acompanhamento: "noite anterior" = carteira teórica da própria estratégia, numa cadeia contínua desde o início da base (o resultado de uma noite não depende do recorte).
  - No OPERAR: "noite anterior" = o que ele **marcou em ★ acompanhar** no pregão anterior, em qualquer estratégia.
  - Noite sem compra zera a regra.
  - Papéis da cesta do **Overnight padrão não bloqueiam** o MIX do dia seguinte (out/2026).
- O **★ acompanhar** é a entrada REAL dele. Nem sempre bate com a lista teórica, porque entre a captura das informações e o leilão a lista mexe.
- **MIX não sugere os papéis do Overnight padrão** que valem na data (out/2026): se o MIX apontar um deles, entra o próximo da fila. Na tabela de ordens, a linha do papel ganha ★ indicando que o MIX também apontou (reforço). Os backtests não mudam por isso.
- **Ordens do leilão de fechamento** (OPERAR, out/2026): uma linha por papel, preço da ordem = fechamento + 5% arredondado para cima (`FOLGA_ORDEM`), quantidade em lotes, valor, total e reserva na corretora; botão "copiar ordens". Papel repetido entre cesta e estratégias vira uma ordem só. "⬇ imagem" baixa a tabela em PNG **e lança cada linha** como ★ acompanhar no grupo "Entradas reais" (baixar de novo no mesmo dia atualiza, não duplica).

## 5. Balanço dentro da noite (out/2026)

- Não entrar em papel cujo **resultado trimestral sai dentro da noite**: depois do fechamento da compra ou antes da abertura da venda (`resultadoNaNoite` em `app/src/resultados.js`).
- Sem horário conhecido → bloqueia os dois lados. Durante o pregão não bloqueia.
- MIX: o papel sai e entra o próximo; o cartão avisa. Ordens do leilão: linha "⛔ NÃO ENTRAR", fora da cópia, da imagem e de Entradas reais. Swing: o sinal vira "ESPERE O BALANÇO".
- Calendário: `dados/resultados_pesquisa.json` (datas pesquisadas e conferidas, com data alternativa quando as fontes divergem) + Yahoo para papéis fora da pesquisa, **sempre sem horário** (o horário do Yahoo para a B3 não é confiável). O usuário pode corrigir no painel "Resultados nos próximos dias".

## 6. Datas

- Em todo lugar do app com data ou período, a escolha tem que ser possível **por dia**, não só por mês.
- Uma noite pertence ao período pela **data da COMPRA**; no gráfico, o ponto é rotulado pela data da compra. Exceção deliberada: a matriz MÊS A MÊS conta pelo dia da venda, para ficar na mesma régua de calendário que POS e índice.

## 7. Dados

- O COTAHIST **não ajusta eventos societários** (split, grupamento, bonificação). O filtro fica na camada de dados, nunca por aba.
- Histórico é sempre sobrescrito pelo COTAHIST (fonte oficial). Cotação do Yahoo só grava como provisória no pregão que o COTAHIST ainda não cobre.
- Todas as abas compartilham o mesmo universo e o mesmo parâmetro de liquidez.

## 8. Cesta do Overnight padrão (a "régua")

- Cesta fixa de papéis com valor em reais, reconstruída do COTAHIST em qualquer período. Única série que não usa peso igual.
- Desde out/2026 tem **vigências** (`ovr3:cesta_vigencias`): cada versão vale para as compras a partir de uma data, e cada noite usa a cesta que valia na data da compra. Trocar os papéis **não reescreve o histórico**. `ovr3:cesta_padrao` continua com a cesta atual para aparelhos antigos.
- Cesta original (até 19/10/2026): PRIO3 R$ 160 mil, PETR4 R$ 35 mil, CMIN3 R$ 35 mil, EMBJ3 R$ 40 mil, BRAV3 R$ 25 mil, MGLU3 R$ 160 mil.
- A partir de 20/10/2026: **MGLU3 R$ 165 mil e EMBJ3 R$ 40 mil** (conferir o padrão em `app/src/App.jsx` e a vigência gravada na nuvem).
- Cesta e itens antigos: arredonda para o lote mais próximo, com **mínimo de 1 lote mesmo que estoure o valor**.

## 9. Imposto (IR/DARF)

- O relatório de IR/DARF (v34, set/2026) foi **retirado em 15/10/2026**: com o MIX repetindo papel em noites seguidas, a apuração deixava de servir. As chaves `ovr3:tipos_ir` e `ovr3:ir_ajustes` ainda existem na nuvem.
- O que foi pesquisado na época (regra geral, não parecer contábil): 15% operação comum, 20% day trade, 20% FII; isenção de R$ 20 mil/mês só para ações em operação comum; DARF 6015, no mês da venda. **Day trade = compra e venda do mesmo papel no mesmo pregão, na mesma corretora** — o mesmo papel em duas noites seguidas gera day trade no dia do meio. A IN RFB 1.585/2015, art. 65, §1º, I fala em mesma instituição intermediadora (repetir por outra corretora não caracterizaria — "confirmar com contador"). Operação pelo clube (CNPJ) não gera DARF para o cotista.
