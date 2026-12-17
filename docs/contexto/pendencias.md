# Pendências e próximos passos

Situação conferida no código em 17/12/2026. Confirmar com o Thiago antes de agir em qualquer item marcado "decisão dele".

## Com prazo

1. **Calendário de resultados do 4T26.** `dados/resultados_pesquisa.json` é da temporada **3T26** (pesquisado em 23/10/2026, 125 eventos). A temporada do 4T26 começa em fev/2027; sem pesquisa nova, a regra "não entrar com balanço na noite" fica só com o Yahoo (sem horário, bloqueando os dois lados). Refazer a pesquisa antes de fev/2027.
2. **Feriados da B3** fixos até 2027 em `app/src/dados.js` (`FERIADOS_B3`) e em `coleta_cotahist.py`. Estender antes de 2028, nos dois lugares.

## Técnicas

3. **Testes no repositório.** O harness jsdom e as checagens de motor eram refeitos a cada sessão e não estão no repo. Fixar em `app/tests/` com `npm test` (carregar base real, navegar todas as abas, rodar backtest; motor comparado noite a noite).
4. **Nomes curtos no fonte reconstruído.** `app/src` veio da descompilação do bundle; dentro das funções há variáveis de uma ou duas letras. Renomear aos poucos, usando `historico/App-v36-fonte.jsx` como referência dos nomes originais — sempre com teste de equivalência.
5. **README da raiz** está na era v10 (Vite, `src/`, `dist/`). E há um `app.js` solto na raiz que não é publicado. Atualizar/remover — decisão dele.
6. **Confiabilidade do Yahoo fora do pregão.** Ponto frágil conhecido; melhorou em 14/10/2026, mas a API não é oficial.

## Dados

7. **Tabela de correção de eventos societários** (decisão dele). Levantamento de 11/09/2026: 137 noites em quarentena, **41 eventos confirmados** com fonte oficial (grupamentos de OIBR3/4, IRBR3, BRPR3, CASH3, BHIA3, MGLU3, HAPV3, GFSA3, SIMH3, AZEV4; desdobramentos de KEPL3, SLCE3, FESA4, BBAS3, VIVT3, SBSP3, AMBP3, DIRR3, ORVR3; bonificações de EGIE3 e AXIA3/6/7; 12 FIIs 1:10, BTCI11 1:9, BCFF11 1:8). Faltam **56 não confirmados** (suspeitas de bonificação em dez/2025–jan/2026: GOAU4, LOGG3, EZTC3, TRIS3, GUAR3, JSLG3, GRND3, CYRE3, BLAU3, ALLD3, VULC3; reestruturações em PCAR3, CMIG3/4, GGBR4, RCSL4), 7 saltos por furo de calendário e candidatas abaixo do limiar (ENGI11 ×0,909 em 28/11/2025). Proposta: tabela fixa (ativo, data ex, tipo, fator, valor distribuído, fonte) aplicada na carga, ajustando preço e quantidade, com a regra dos 20% como rede de segurança. Ele pediu o levantamento completo antes de decidir; a conversa parou no meio (https://claude.ai/chat/f06cccd6-1eb9-407d-a0df-1c3a1bfa41c9).
8. **Lote de FII e ETF.** O lote é editável por ticker, mas não há classificação automática (FII = 1).

## Estratégias (decisão dele)

9. **MÉDIA, MÉDIA APARADA e Queda Forte no Fundo:** remoção sugerida em 24/09/2026 (rendem 0,05–0,08%/noite); continuam no código, junto com o controle "Janela (pregões)".
10. **Aviso em Prêmio e Cabo de Guerra** ("não seguir isoladas"): sugerido em 24/09; não encontrado no código atual.
11. **VWAP ao vivo** (barras de 5 min do Yahoo): opcional, só se for seguir estratégias isoladas.
12. **Projeto de day trade** (iniciado 27/09/2026, separado deste app): herda as regras do overnight (líquido de taxa, piso podado, filtro de evento, capital fixo com soma — a validar no intraday —, período por dia, lotes de 100). Precisa de candles de 1 ou 5 min (rever limite de armazenamento), lógica de entrada/saída, stop/alvo e horário. Só existe um prompt de partida; ponto de partida medido: o Leilão de Abertura.

## Informações que faltam (perguntar)

13. **Escala do clube × operação pessoal** e membros/regras do clube (ver `o-clube-e-fontes.md`).
14. **URL do site no Netlify.**
15. **Repetir papel × day trade no IR:** "confirmar com contador" (IN RFB 1.585/2015, art. 65, §1º, I).
