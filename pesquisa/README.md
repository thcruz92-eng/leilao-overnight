# Pesquisa

Scripts das pesquisas de set/2026, trazidos do Project do claude.ai. Não fazem parte do site.

| Arquivo | O que é |
|---|---|
| `pesquisa_motor_v34.py` | réplica em Python do motor do app v34 (engine + fatores novos + estratégias novas + laboratório do MIX, concatenados). Conferida contra o JS: mesmas noites, papéis e retornos nas 11 carteiras |
| `pesquisa_micro.py` | painel papel × noite, histórico do papel (só passado) e simulador de fila do MIX |
| `checagem_fila_v35.py` | checagem que derrubou a vantagem da "fila nova" |

Os arquivos originais eram módulos separados (`engine.py`, `factors.py`, `newstrats.py`, `mixlab.py`, `build_pack3.py`, `panel.py`, `hist_feats.py`, `sim.py`) e foram concatenados; os `import engine`/`from factors import …` precisam ser ajustados para rodar. O caminho padrão da base em `load_base` aponta para o ambiente antigo — passar `public/base_b3.json`.

Diferenças em relação ao app atual: a réplica é da v34 (sem as 6 emendas da v35, que `pesquisa_micro.py` acrescenta, sem termômetro, sem a exclusão dos papéis do Overnight padrão e sem a regra de balanço). Relatórios dos resultados: `docs/pesquisa/`.
