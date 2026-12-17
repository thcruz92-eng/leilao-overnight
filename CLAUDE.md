# Leilão Overnight — contexto para o Claude Code

App web pessoal do Thiago para **operar, backtestar e acompanhar operações overnight na B3**: comprar no leilão de fechamento do pregão D e vender no leilão de abertura de D+1. React compilado com esbuild num único `public/app.js`, publicado no Netlify; base histórica do COTAHIST coletada por GitHub Actions. Usado principalmente em **tablet Android** e no PC.

O conhecimento acumulado de jul–out/2026 (conversas no claude.ai, versões v1–v36 e as sessões de out/2026 no Claude Code) está em `docs/contexto/`. Leia o arquivo do assunto **antes** de mexer nele:

| Arquivo | Quando ler |
|---|---|
| `docs/contexto/regras-de-negocio.md` | antes de qualquer mudança em cálculo, estratégia, resultado ou tela que mostre número |
| `docs/contexto/arquitetura-e-dados.md` | antes de mexer em coleta, base, cotação ao vivo, nuvem, build ou deploy |
| `docs/contexto/estrategias.md` | antes de mexer no motor, no MIX, no Swing ou nos benchmarks |
| `docs/contexto/pesquisa.md` | antes de propor estratégia nova ou mudar parâmetro "porque parece melhor" |
| `docs/contexto/historico-e-decisoes.md` | antes de desfazer algo — quase tudo tem um porquê registrado |
| `docs/contexto/pendencias.md` | quando o Thiago perguntar "o que falta" ou pedir próximo passo |
| `docs/contexto/glossario.md` | termos do app (noite, cesta, júri, termômetro, tombo…) |
| `docs/contexto/o-clube-e-fontes.md` | clube de investimentos, de onde veio cada informação, links das conversas antigas |

## Como o Thiago trabalha (obrigatório)

- **Português do Brasil**, direto e prático. Sem enrolação, sem elaboração não pedida, sem excesso de informação.
- Usar o **nome exato** de botões, abas e menus ao dar instrução.
- Ele manda **vários ajustes numa mensagem só**. Recebeu ajuste → aplica, valida e entrega. **Não perguntar se quer mais alguma mudança.**
- Não perguntar o que já foi respondido na mesma sessão.
- **Nunca afirmar o dia da semana de uma data de memória**: calcular com código.
- Ele confere números específicos contra a base e percebe quando a tela mostra uma coisa e o motor calcula outra. A **mesma função** tem que governar todas as entradas (ranking, sinais, backtest, exportação, tela).
- Quando uma regra muda, o texto muda **em todo lugar** onde ela aparece (inclusive no Read me).

## Interface (regras fixas)

- **Sem número de versão nem histórico de versão na tela** ("v13", "como na v34"…). O app tem que se explicar sozinho. A versão no cabeçalho é a data/hora do build (`__PUBLICADO_EM__`).
- Explicação só em **botão que abre no clique** ("?"). Nunca caixa que abre no hover.
- Prefere **mais** informação nos cabeçalhos recolhidos, não menos.
- Toda escolha de data/período tem que permitir escolher **por dia**, não só por mês.
- Tem que funcionar bem no **celular/tablet** (abas no rodapé no celular).

## Regras de negócio que nunca podem quebrar (detalhe em `docs/contexto/regras-de-negocio.md`)

1. **Taxa:** todo resultado, em toda tela, é **líquido** da taxa por operação (padrão 0,046%), cobrada **uma vez por noite operada** (compra + venda juntas), descontada **na origem** (`serieDoAtivo` em `dados.js`). Noite sem operação não paga. O que só fica posicionado (POS, IBOV, comprar-e-segurar) não paga; benchmark que opera toda noite paga.
2. **Capital fixo, soma — não juros compostos.** Ele aporta sempre o mesmo valor nominal e saca o lucro. Dia → mês → ano → total é **SOMA**. Drawdown ("tombo") em pontos percentuais do capital. Composição só para o que é posição (POS, IBOV, renda fixa).
3. **Piso de liquidez único e absoluto:** nenhuma estratégia, em nenhuma hipótese, escolhe papel com média de volume financeiro dos últimos 20 pregões abaixo do piso (padrão R$ 40 MM). A média **descarta os 10% de pregões de maior volume** da janela. Um número só, para todos os motores. Exceção: o que ele escolhe à mão (cesta do Overnight padrão, lançamento direto em grupo) passa, mas fica marcado.
4. **Lotes de 100**; R$ 10.000 por papel como padrão no OPERAR; valor ↔ ações sincronizados nos dois sentidos.
5. **Não repete o mesmo papel em duas noites seguidas** (estratégia "MIX sem repetir"). No backtest a véspera é a carteira teórica; no OPERAR é o que ele marcou em **★ acompanhar** no pregão anterior. O ★ é a entrada **real**.
6. **Noite pertence ao período pela data da COMPRA.**
7. **COTAHIST não ajusta eventos societários** → filtro na camada de dados (`montarDataset`), nunca por aba. COTAHIST sempre sobrescreve o que veio do Yahoo.
8. **Balanço dentro da noite:** não entrar em papel cujo resultado sai entre o fechamento da compra e a abertura da venda (`resultados.js`).

## Código

- Fonte em `app/src/` (ver `app/README.md` para o mapa dos módulos). O `app/src` foi **reconstruído a partir do bundle compilado** em out/2026: dentro das funções ainda há variáveis de nome curto herdadas da minificação.
- `historico/App-v36-fonte.jsx` é o **fonte original** da v36 (24/09/2026), com os nomes originais de variáveis e comentários. Não é compilado nem usado pelo site; serve para entender o que um trecho reconstruído faz. Desde então o app mudou (ver `docs/contexto/historico-e-decisoes.md`).
- Nomes mudaram na reconstrução. As conversas antigas, os relatórios em `docs/pesquisa/` e os scripts em `pesquisa/` usam os nomes da v36:

  | v36 (antigo) | `app/src` (atual) |
  |---|---|
  | `calcularOvernight` | `serieDoAtivo` (`dados.js`) |
  | `computeDataset` | `montarDataset` (`dados.js`) |
  | `ENCADEAMENTO` / `dsEncadeado` | `TICKERS_ANTIGOS` / `encadearDataset` (`dados.js`) |
  | `FORA_DO_UNIVERSO` | `TICKERS_IGNORADOS` (`dados.js`) |
  | `LIMITE_GAP` / `LIMITE_GAP_COM_NIVEL` | `LIMITE_SALTO` / `LIMITE_SALTO_ABERTURA` (`dados.js`) |
  | `mergeIntoStore` | `mesclarNaBase` (`dados.js`) |
  | `fetchBaseRemota` / `fetchCotacoesAoVivo` | `buscarBaseOficial` / `buscarCotacoesAoVivo` (`dados.js`) |
  | `liquidezMedia` | `liquidezNoDia` (`estrategias.js`) |
  | `computeIndicadores` | `prepararIndicadores` (`estrategias.js`) |
  | `recortarRes` / `recortarPacote` | `recortarResultado` / `recortarResultados` (`estrategias.js`) |
- O bundle `public/app.js` **nunca** é editado à mão.
- `app.js` solto na **raiz** do repo é um arquivo antigo, não é o que o site publica (o site publica `public/`).
- O `README.md` da raiz é da época da v10 (fala em Vite, `src/`, `dist/`) e está desatualizado nas partes de estrutura e build. Valem `app/README.md` e este arquivo.

## Build, validação e entrega

```bash
cd app && npm ci && npm run build   # gera ../public/app.js
```

- O Netlify **não compila**: publica `public/` como está. Depois de mudar código, commitar **juntos** `app/src/...` e `public/app.js`.
- **Validar antes de entregar:** build do esbuild sem erro **e** teste rodando de verdade (Node/jsdom ou Playwright) com a base real: carregar `public/base_b3.json`, navegar todas as abas e rodar o backtest. Erro de runtime que análise estática não vê já aconteceu (hook declarado antes da dependência, função apagada em refatoração). Mudança de motor: comparar nova × anterior noite a noite.
- Notas do harness jsdom: `runScripts: "outside-only"` + `window.eval(bundle)`; precisa de `ResizeObserver`, `matchMedia`, `requestAnimationFrame`, `window.storage` falso e `fetch` devolvendo a base real.
- **Entrega:** trabalhar em branch `claude/...` e abrir PR; o Thiago mescla em `main`. Cada commit em `main` que não seja só de dados dispara deploy no Netlify (~15 créditos de um plano de 1.000/mês dividido com outros projetos). Commits de dados usam `[skip ci]`/`[skip netlify]`; o `netlify.toml` tem regra `ignore` como segunda camada.
- Depois do deploy (30–120 s), conferir a data do build no cabeçalho do app.

## Não fazer sem o Thiago pedir

- Mudar o júri do MIX, o termômetro, o piso padrão ou a taxa "porque o backtest ficou melhor" — a pesquisa mostrou que escolher pelo passado não se sustenta fora da amostra (`docs/contexto/pesquisa.md`).
- Recalcular o histórico com o universo de hoje (ele quer o total da estratégia com o histórico cheio).
- Mexer em workflows de coleta (`.github/workflows/`) sem entender o histórico de falhas em `docs/contexto/arquitetura-e-dados.md`.
- Apagar dados do usuário na nuvem (`netlify/functions/dados.mjs`, Netlify Blobs). Os dados lançados no PC são os mais importantes de preservar.
