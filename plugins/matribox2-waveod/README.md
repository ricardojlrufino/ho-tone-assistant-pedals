# Matribox II Pro com waveod

Plugin para a Sonicake Matribox II Pro (QME-200) com o firmware [waveod](https://github.com/zxmarcos/waveod) (MIT). Usa o protocolo do editor original que o waveod mantém, mais dois pedidos próprios dele (lista de efeitos e faixas dos knobs), opcionais.

**Faz:** ler e trocar preset (240), nomes, ligar/desligar, trocar, colocar, tirar e mover efeitos, knobs, volume do preset, salvar, acompanhar o que muda no pedal, assistente de IA.

**Cadeia livre em módulos fixos:** o pedal tem 12 blocos de qualquer categoria. O plugin os distribui em módulos por categoria; `+1` e `+2` recebem o que sobrar. "(vazio)" tira o bloco. Cenas, rotas paralelas, IRs e capturas não são editados aqui.

**Volume do preset:** é o módulo `VOL`, fixo no fim e sempre ligado, como no plugin da GP-5/GP-50. `VOL 2` é o bloco de volume da própria cadeia.

**Validação:** testado contra o código do waveod 0.6.0 compilado para PC, com os bytes SysEx passando pelo protocolo real. Em hardware (Matribox II Pro com waveod 0.6 e VFX, no Chrome do Windows): ler preset, cadeia, volume e a lista de efeitos, com os VFX instalados; trocar de preset; girar knobs; ligar e desligar blocos; o módulo `VOL`. **Falta validar em hardware:** o som depois das mudanças, trocar, colocar e tirar efeitos, mover blocos, salvar e o assistente de IA.

**Atenção à detecção:** o `portHint` da Matribox 1 no app (`/matribox/i`) casa com "Matribox II PRO" e ganha deste plugin, travando o seletor. Com `/matribox(?!\s*(ii|2))/i` no app, este plugin é detectado.
